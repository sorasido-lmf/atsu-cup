// gas/Code.gs をGASへ送り、既存のデプロイ(同じ /exec URL)を新しいバージョンへ切り替える。
// 切り替え後に実際のURLを叩き、新しいコードが動いていなければ元のバージョンへ戻す。
//
// clasp push を使わないのは、GAS側のファイル一式(マニフェストを含む)を手元の内容で
// 置き換えてしまうため。ここではコードのファイル1つだけを差し替える。
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const API = 'https://script.googleapis.com/v1/projects/';
const POLL_MS = Number(process.env.POLL_MS || 5000);
const POLL_COUNT = 24; // 5秒 × 24 = 最大2分待つ
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `clasp login` が作る ~/.clasprc.json から認証情報を取り出す(v2/v3の両形式) */
function readCredentials(json) {
  let c;
  try { c = JSON.parse(json); } catch { throw new Error('CLASPRC_JSON がJSONとして読めません。登録し直してください。'); }
  const v3 = c.tokens && c.tokens.default;
  const cred = v3
    ? { client_id: v3.client_id, client_secret: v3.client_secret, refresh_token: v3.refresh_token }
    : { client_id: c.oauth2ClientSettings?.clientId, client_secret: c.oauth2ClientSettings?.clientSecret, refresh_token: c.token?.refresh_token };
  if (!cred.client_id || !cred.client_secret || !cred.refresh_token) throw new Error('CLASPRC_JSON に必要な値がありません。`clasp login` をやり直して登録してください。');
  return cred;
}

async function getAccessToken(cred) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ ...cred, grant_type: 'refresh_token' })
  });
  if (!res.ok) throw new Error(`Googleの認証に失敗しました(${res.status})。\`clasp login\` をやり直し、CLASPRC_JSON を登録し直してください。`);
  return (await res.json()).access_token;
}

async function main() {
  const { CLASPRC_JSON, GAS_SCRIPT_ID, UPLOAD_ONLY } = process.env;
  if (!CLASPRC_JSON || !GAS_SCRIPT_ID) {
    console.log('::warning::Secrets(CLASPRC_JSON / GAS_SCRIPT_ID)が未設定のため、GASへは反映していません。');
    return;
  }
  const execUrl = readFileSync('gas-config.js', 'utf8').match(/https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec/);
  if (!execUrl) throw new Error('gas-config.js から GAS_URL を読み取れません。');
  const [healthUrl, deploymentId] = [execUrl[0] + '?health=1', execUrl[1]];

  // 「いま動いているのがこのコードか」を外から確かめられるよう、内容のハッシュを埋め込む
  const raw = readFileSync('gas/Code.gs', 'utf8');
  const sha = createHash('sha256').update(raw).digest('hex');
  const source = raw.replace("var CODE_SHA = '';", `var CODE_SHA = '${sha}';`);
  if (source === raw) throw new Error("gas/Code.gs に var CODE_SHA = ''; がありません。");

  const accessToken = await getAccessToken(readCredentials(CLASPRC_JSON));
  const api = async (method, path, body) => {
    const res = await fetch(API + encodeURIComponent(GAS_SCRIPT_ID) + path, {
      method, headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`Apps Script API ${method} ${path} が失敗しました(${res.status}): ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };
  const codeFileOf = (files) => {
    const code = files.filter((f) => f.type === 'SERVER_JS');
    if (code.length !== 1) throw new Error(`GAS側のコードのファイルが1つではありません(${code.map((f) => f.name).join(', ') || 'なし'})。どれを差し替えるか決められないため中止しました。`);
    return code[0];
  };

  // --- 書き込む前の確認 ---
  const { files } = await api('GET', '/content');
  const codeFile = codeFileOf(files);
  const manifest = JSON.parse(files.find((f) => f.type === 'JSON' && f.name === 'appsscript').source);
  if (manifest.webapp?.executeAs !== 'USER_DEPLOYING' || manifest.webapp?.access !== 'ANYONE_ANONYMOUS') {
    throw new Error('GASのマニフェスト(appsscript.json)に、今と同じウェブアプリ設定がありません。このままデプロイするとURLが使えなくなるため中止しました。gas/README.md「GitHubからの自動デプロイ」を見てください。');
  }

  if (codeFile.source !== source) {
    codeFile.source = source;
    await api('PUT', '/content', { files: files.map(({ name, type, source }) => ({ name, type, source })) });
    console.log('コードを送りました。');
  } else console.log('GASエディタ上のコードは既に最新です。');
  if (UPLOAD_ONLY === 'true') { console.log('upload_only のため、デプロイはしていません。'); return; }

  const deploymentPath = '/deployments/' + deploymentId;
  const previous = (await api('GET', deploymentPath)).deploymentConfig;
  if (!previous?.versionNumber) throw new Error('今のデプロイのバージョンが分からず、失敗時に戻せないため中止しました。');
  const deployed = await api('GET', '/content?versionNumber=' + previous.versionNumber);
  if (codeFileOf(deployed.files).source === source) { console.log('デプロイ済みのコードと同じため、何もしません。'); return; }

  // --- 切り替え ---
  const commit = (process.env.GITHUB_SHA || '').slice(0, 7);
  const { versionNumber } = await api('POST', '/versions', { description: 'GitHub ' + commit });
  const switchTo = (config) => api('PUT', deploymentPath, { deploymentConfig: {
    scriptId: GAS_SCRIPT_ID, manifestFileName: 'appsscript', versionNumber: config.versionNumber, description: config.description || ''
  } });
  try {
    await switchTo({ versionNumber, description: 'GitHub ' + commit });
    await waitUntilHealthy(healthUrl, sha);
  } catch (e) {
    await switchTo(previous);
    throw new Error(`${e.message}\nバージョン${previous.versionNumber}へ戻しました。権限が増えた変更なら、GASエディタで関数を1つ実行して承認してから、もう一度実行してください。`);
  }
  console.log(`✅ バージョン${versionNumber}をデプロイし、動作を確認しました(前はバージョン${previous.versionNumber})。`);
}

/** 未承認の権限があるとJSONではなくエラー画面が返るため、ここで検知できる */
async function waitUntilHealthy(url, sha) {
  let last = '';
  for (let i = 0; i < POLL_COUNT; i++) {
    await sleep(POLL_MS);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      const body = await res.json();
      if (body.ok && body.codeSha === sha) return;
      last = body.error || '前のバージョンが応答しています';
    } catch (e) { last = '正常な応答がありません(' + e.message.slice(0, 80) + ')'; }
  }
  throw new Error('新しいバージョンが動いていることを確認できませんでした: ' + last);
}

main().catch((e) => { console.error('❌ ' + e.message); process.exitCode = 1; });
