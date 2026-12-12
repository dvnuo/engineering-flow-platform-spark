// The pages of the stand-in's apps: one from the Portal, and one being made,
// tried with Spark's real helper in it.

import devHelper from '../../../internal/apps/sdk/dev.js?raw';
import type { AppDraft } from '../api';

// Only the browser stand-in uses these examples. They stay inside the trial
// frame, with no assistant, file access, or remote side effects.
function demoContent(draft: AppDraft, language: string) {
  const request = draft.name + ' ' + draft.description;
  const weekly = /周报|週報|weekly report/i.test(request);
  const zh = language ? language.startsWith('zh') : /[一-鿿]/.test(request);
  const traditional = language.includes('Hant') || (!language && /週報|截圖|清單/.test(request));
  const words = (en: string, hans: string, hant: string) => !zh ? en : traditional ? hant : hans;
  return { weekly, words };
}

export function draftReply(draft: AppDraft, language: string, first: boolean) {
  const { weekly, words } = demoContent(draft, language);
  if (!first) return words(
    'This browser demo can show the sample and your comments. It cannot change the app’s files.',
    '浏览器演示可以展示示例和你的反馈，无法实际修改应用文件。',
    '瀏覽器示範可以顯示範例和你的意見，無法實際修改應用程式檔案。');
  return weekly ? words(
    'Try editing the sample notes in the preview and building a report. This browser demo uses a preset example and does not generate files.',
    '可以在旁边的预览里改几条示例记录，试着整理成周报。浏览器演示使用预设示例，不会生成实际文件。',
    '你可以在旁邊的預覽修改幾項範例記錄，試着整理成週報。瀏覽器示範使用預設範例，不會產生實際檔案。') : words(
    'The preview shows your request and a sample checklist you can try. This browser demo does not generate files or run your requested workflow.',
    '旁边显示了你的需求和一份可以试用的示例清单。浏览器演示不会生成实际文件或执行你描述的工作。',
    '旁邊顯示了你的需求和一份可以試用的範例清單。瀏覽器示範不會產生實際檔案或執行你描述的工作。');
}

const escapeText = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function draftPage(draft: AppDraft, language: string) {
  const { weekly, words } = demoContent(draft, language);
  const groups = [
    words('Completed', '已完成', '已完成'),
    words('Follow up', '待跟进', '待跟進'),
    words('Next week', '下周计划', '下週計劃'),
  ];
  const example = weekly ? words(
    'Reviewed the design\nPending customer feedback\nNext week prepare the demo',
    '完成设计评审\n待跟进客户反馈\n下周准备演示',
    '完成設計評審\n待跟進客戶意見\n下週準備示範') : words(
    'Choose inputs\nReview the steps\nCheck results',
    '确认输入内容\n核对处理步骤\n检查结果',
    '確認輸入內容\n核對處理步驟\n檢查結果');
  const action = weekly ? words('Make a report', '整理周报', '整理週報') : words('Make a checklist', '生成检查清单', '產生檢查清單');
  return `<!doctype html><html><head><meta charset="utf-8"><script>${devHelper}<\/script><style>
    :root{color-scheme:light dark;font:14px/1.55 system-ui,sans-serif}
    body{margin:20px;background:Canvas;color:CanvasText;overflow-wrap:anywhere}
    small{opacity:.75}h2{margin:10px 0 4px;font-size:19px}p{margin:4px 0 18px}
    textarea,button{font:inherit;border-radius:8px;padding:7px 10px}
    textarea{display:block;width:100%;box-sizing:border-box;margin:5px 0 10px;resize:vertical}
    button{background:#1762be;color:white;border:none;cursor:pointer}
    #result{margin-top:14px;padding:12px;border:1px solid #8886;border-radius:8px;white-space:pre-wrap;user-select:text}
    #result:empty{display:none}label{display:block}
  </style></head><body>
  <small>${words('Browser demo · Sample data', '浏览器演示 · 示例数据', '瀏覽器示範 · 範例資料')}</small>
  <h2>${escapeText(draft.name)}</h2><p>${escapeText(draft.description)}</p>
  <label>${weekly ? words('Sample notes, one per line', '示例记录，每行一条', '範例記錄，每行一項') : words('Example steps, one per line', '示例步骤，每行一项', '範例步驟，每行一項')}
  <textarea id="steps" rows="4">${example}</textarea></label>
  <button id="try">${action}</button><div id="result" aria-live="polite"></div>
  <script>
    addEventListener('message', ({source, data}) => {
      if (source !== parent) return;
      const theme = data?.method === 'spark.context' ? data.params?.theme : data?.result?.context?.theme;
      if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme;
    });
    parent.postMessage({jsonrpc:'2.0', id:1, method:'spark.initialize', params:{}}, '*');
    const result = document.getElementById('result');
    document.getElementById('try').onclick = () => {
      const lines = document.getElementById('steps').value.split('\\n').map(line => line.trim()).filter(Boolean);
      result.replaceChildren();
      if (${weekly}) {
        const groups = ${JSON.stringify(groups)}.map(title => [title]);
        for (const line of lines) {
          const index = /下周|下週|next week/i.test(line) ? 2 : /待|跟进|跟進|pending|follow up/i.test(line) ? 1 : 0;
          groups[index].push('• ' + line);
        }
        result.textContent = groups.map(group => group.join('\\n')).join('\\n\\n');
      } else {
        const progress = document.createElement('strong');
        const count = () => { progress.textContent = result.querySelectorAll('input:checked').length + ' / ' + lines.length; };
        result.append(progress);
        for (const line of lines) {
          const item = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.onchange = count;
          item.append(input, ' ' + line);
          result.append(item);
        }
        count();
      }
    };
    //# sourceURL=spark-demo-draft.js
  <\/script></body></html>`;
}

// The preview's app: a page of its own that speaks to the page as the SDK does.
export const samplePage = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font:14px 'Segoe UI',system-ui,sans-serif;margin:24px;color:#212121;background:#fff}
:root[data-theme=dark] body{color:#f5f5f5;background:#191919}
button{font:inherit;padding:4px 12px;margin-right:6px}pre{background:rgba(127,127,127,.12);padding:8px;border-radius:6px}
</style></head><body><h2>Hello Spark (preview)</h2>
<button id="a">Save a note</button><button id="b">Pick a folder</button><button id="c">Run jira</button><button id="d">Open a link</button>
<pre id="out">…</pre><script>
var n=1,w={};addEventListener('message',function(e){if(e.source!==parent)return;var m=e.data;
if(m.method==='spark.context'){document.documentElement.dataset.theme=m.params.theme;return}
if(w[m.id]){w[m.id](m.error?{error:m.error}:m.result);delete w[m.id]}});
function call(method,params){return new Promise(function(r){var id=n++;w[id]=r;parent.postMessage({jsonrpc:'2.0',id:id,method:method,params:params||{}},'*')})}
function show(x){document.getElementById('out').textContent=JSON.stringify(x,null,2)}
call('spark.initialize').then(function(i){document.documentElement.dataset.theme=i.context.theme;show(i)});
document.getElementById('a').onclick=function(){call('spark.storage.set',{key:'note',value:new Date().toISOString()}).then(function(){return call('spark.storage.get',{key:'note'})}).then(show)};
document.getElementById('b').onclick=function(){call('spark.files.pickFolder').then(show)};
document.getElementById('c').onclick=function(){call('spark.connector.run',{connector:'jira',args:['issue','view','DEMO-1','--json']}).then(show)};
document.getElementById('d').onclick=function(){call('spark.ui.openLink',{url:'https://jira.demo.example/browse/DEMO-1'}).then(show)};
<\/script></body></html>`;

/** The page of the app being made: Spark's helper first, as the app server puts it, and a bug to find. */
export const trialPage = () => `<!doctype html><html><head><meta charset="utf-8"><script>${devHelper}<\/script><style>
body{font:14px 'Segoe UI',system-ui,sans-serif;margin:20px;color:#212121;background:#fff}
:root[data-theme=dark] body{color:#f5f5f5;background:#191919}
h2{margin:0 0 12px}label{display:block;margin:10px 0}input{font:inherit;padding:4px 8px;margin-left:6px}
button{font:inherit;padding:5px 12px;margin:0 6px 6px 0}.note{color:#777;font-size:12px}
</style></head><body><h2>Release notes</h2>
<p class="note">Drafts the notes of a release from its Jira issues.</p>
<label>Version <input id="version" placeholder="2.4.0"></label>
<button id="draft">Draft the notes</button><button id="jira">Fetch issues</button>
<ul id="notes"></ul><script>
var n=1,w={};addEventListener('message',function(e){if(e.source!==parent)return;var m=e.data;
if(m&&m.method==='spark.context'){document.documentElement.dataset.theme=m.params.theme;return}
if(m&&w[m.id]){w[m.id](m.error?{error:m.error}:m.result);delete w[m.id]}});
function call(method,params){return new Promise(function(r){var id=n++;w[id]=r;parent.postMessage({jsonrpc:'2.0',id:id,method:method,params:params||{}},'*')})}
call('spark.initialize').then(function(i){document.documentElement.dataset.theme=i.context.theme;console.log('release notes ready for', i.app.name)});
document.getElementById('draft').onclick=function(){var v=document.getElementById('version').value;
var li=document.createElement('li');li.textContent='Release '+v.trim()+': '+v.lenght.toFixed(0)+' changes';document.getElementById('notes').appendChild(li)};
document.getElementById('jira').onclick=function(){call('spark.connector.run',{connector:'jira',args:['issue','list']}).then(function(r){
var li=document.createElement('li');li.textContent=r&&r.error?'Jira: '+r.error.message:'Jira answered';document.getElementById('notes').appendChild(li)})};
//# sourceURL=spark-demo-release-notes.js
<\/script></body></html>`;
