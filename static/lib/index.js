// dsh-memory-db — Host half (static / composition plugin)
//
// A regular DSH plugin loaded from the composition (cordis.patch.yml row), so
// it survives process restarts — unlike the dynamic form in ../plugin.
//
// Responsibilities:
//  1. settings.register('memory-db') namespace (persisted in settings.yaml)
//     holding the global default and per-workspace overrides; legacy switches
//     (storageDomain 'memory_db' table + per-project config.json) are read as
//     fallback so existing state survives the migration.
//  2. agent/pre-step: three-state classifier (recall/continue/shift) via a
//     resident continuable subagent (B) with inline fallback (A), keyword
//     search, budgeted memory injection, byte-identical dedupe, and dynamic
//     history compaction on injection rounds only.
//  3. Session/event collection of question/answer pairs + title evolution.
//  4. webServer routes: POST /dsh-memory-db/api (client JSON API, replacing
//     the dynamic-plugin harness.handle channel) and /memory-db-admin
//     (management page).
//  5. tools.register: memory_search / memory_admin.
//
// 零外部依赖:本文件不 import @deepseek-ai/*(cordis/schemastery),只依赖 node: 内置模块。
// 原因是 link/junction 安装时 Node ESM 会按 realpath 的祖先链解析依赖,而源码目录
// (release/.../static) 祖先链上没有 node_modules —— 一旦 import cordis 就会
// ERR_MODULE_NOT_FOUND 导致整个插件激活失败。插件形态改为普通 Cordis 对象插件,
// schemastery schema 在 settings 可用时才动态 import(失败则退回文件开关)。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const SETTINGS_NS = 'memory-db'
/** Source plugin name stamped into injected messages. */
export const PLUGIN = 'memory-db'
/** Exact webServer route serving the client JSON API. */
export const ROUTE_PATH = '/dsh-memory-db/api'


// ============================================================================
// 管理网页 HTML(标题演变面板优雅化:初始标题 + 于时间变更为)
// ============================================================================
const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>记忆库管理</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif; background: #f5f6f8; color: #222; }
header { background: #fff; border-bottom: 1px solid #e3e6ea; padding: 14px 20px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
h1 { font-size: 18px; font-weight: 600; }
.stats { display: flex; gap: 18px; font-size: 13px; color: #555; }
.stats b { color: #4d6bfe; font-size: 15px; margin-right: 4px; }
main { padding: 16px 20px; max-width: 1280px; margin: 0 auto; }
.toolbar { background: #fff; border: 1px solid #e3e6ea; border-radius: 10px; padding: 12px 14px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
.toolbar label { font-size: 13px; color: #666; }
select, input, textarea, button { font: inherit; }
select, input[type=text], input[type=datetime-local] { padding: 6px 10px; border: 1px solid #d4d8de; border-radius: 6px; background: #fff; font-size: 13px; }
button { padding: 6px 14px; border: 1px solid #d4d8de; border-radius: 6px; background: #fff; cursor: pointer; font-size: 13px; }
button:hover { border-color: #4d6bfe; color: #4d6bfe; }
button.primary { background: #4d6bfe; border-color: #4d6bfe; color: #fff; }
button.primary:hover { background: #3d5bf0; color: #fff; }
button.danger { color: #d92d20; border-color: #eaa7a2; }
button.danger:hover { background: #fef3f2; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
.q { flex: 1; min-width: 220px; }
.panel { background: #fff; border: 1px solid #e3e6ea; border-radius: 10px; overflow: hidden; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid #eef0f3; vertical-align: top; }
th { background: #fafbfc; color: #666; font-weight: 600; white-space: nowrap; }
td.time { white-space: nowrap; color: #888; font-size: 12px; }
td.proj { white-space: nowrap; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; background: #eef1ff; color: #4d6bfe; }
.badge.off { background: #f0f1f3; color: #888; }
.cell { max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cell:hover { white-space: normal; overflow: visible; background: #fafbfc; }
.empty { padding: 40px; text-align: center; color: #999; }
.pager { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 10px; font-size: 13px; color: #666; }
.bulk { display: flex; gap: 10px; align-items: center; padding: 8px 12px; font-size: 13px; color: #555; }
.dialog-mask { position: fixed; inset: 0; background: rgba(0,0,0,0.35); display: none; align-items: center; justify-content: center; z-index: 50; }
.dialog-mask.open { display: flex; }
.dialog { background: #fff; border-radius: 12px; width: 640px; max-width: 94vw; max-height: 88vh; overflow: auto; padding: 18px 20px; }
.dialog h3 { font-size: 16px; margin-bottom: 12px; }
.dialog label { display: block; font-size: 13px; color: #555; margin: 10px 0 4px; }
.dialog textarea { width: 100%; min-height: 72px; padding: 8px 10px; border: 1px solid #d4d8de; border-radius: 6px; resize: vertical; font-size: 13px; }
.dialog .actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 14px; }
.hint { font-size: 12px; color: #999; margin-top: 4px; }
.error { color: #d92d20; font-size: 13px; }
.ok { color: #12b76a; font-size: 13px; }
.msg { margin-left: auto; font-size: 13px; }
.project-card { display: flex; gap: 18px; flex-wrap: wrap; align-items: center; background:#fff; border:1px solid #e3e6ea; border-radius:10px; padding: 10px 14px; margin-bottom: 14px; font-size: 13px; color:#555; }
.project-card b { color: #222; }
.project-card .tag { color: #999; }
.title-item { margin: 8px 0; padding: 8px 10px; background: #fafbfc; border-radius: 8px; font-size: 13px; }
.title-item .cur { font-weight: 600; color: #222; }
.title-item .hist { color: #555; font-size: 12px; margin-top: 2px; line-height: 18px; }
.title-item .hist .t { color: #999; margin-right: 4px; }
</style>
</head>
<body>
<header>
  <h1>📚 记忆库管理</h1>
  <div class="stats" id="stats"></div>
  <span class="msg" id="msg"></span>
</header>
<main>
  <div class="project-card" id="projectCard"></div>
  <div class="toolbar">
    <label>项目</label>
    <select id="project"><option value="all">全部项目</option></select>
    <input class="q" type="text" id="q" placeholder="关键词模糊搜索(问题与回答)...">
    <label>时间从</label>
    <input type="datetime-local" id="from">
    <label>到</label>
    <input type="datetime-local" id="to">
    <button class="primary" id="searchBtn">搜索</button>
    <button id="resetBtn">重置</button>
    <button id="exportBtn">导出筛选结果</button>
    <button id="addBtn">添加问答</button>
    <button id="importBtn">批量导入</button>
    <button id="dedupeBtn">去重</button>
    <button class="danger" id="clearBtn">清空项目</button>
  </div>
  <div class="panel">
    <table>
      <thead><tr><th style="width:32px"><input type="checkbox" id="selAll"></th><th>时间</th><th>项目</th><th>会话</th><th>问题</th><th>回答</th><th style="width:70px">操作</th></tr></thead>
      <tbody id="tbody"></tbody>
    </table>
    <div class="empty" id="empty" style="display:none">暂无数据</div>
    <div class="bulk" id="bulk" style="display:none">
      <span id="selCount">已选 0 条</span>
      <button class="danger" id="bulkDelBtn">删除选中</button>
    </div>
    <div class="pager">
      <button id="prevBtn">上一页</button>
      <span id="pageInfo"></span>
      <button id="nextBtn">下一页</button>
    </div>
  </div>
  <div class="panel" id="titlePanel" style="margin-top:14px; display:none;">
    <div style="padding:10px 14px; font-weight:600; font-size:14px;">会话标题变更历史</div>
    <div id="titleList" style="padding:0 14px 12px;"></div>
  </div>
</main>

<div class="dialog-mask" id="addMask">
  <div class="dialog">
    <h3>添加问答对</h3>
    <label>项目 <span class="error">*</span></label>
    <select id="addProject" style="width:100%"></select>
    <label>问题 <span class="error">*</span></label>
    <textarea id="addQuestion" placeholder="用户提问内容"></textarea>
    <label>回答 <span class="error">*</span></label>
    <textarea id="addAnswer" placeholder="模型回答内容"></textarea>
    <label>时间 <span class="error">*</span></label>
    <input type="datetime-local" id="addTime" style="width:100%">
    <div class="hint">带 <span class="error">*</span> 的为必填项,全部填写后才能添加。</div>
    <div class="actions">
      <button id="addCancel">取消</button>
      <button class="primary" id="addConfirm" disabled>添加</button>
    </div>
  </div>
</div>

<div class="dialog-mask" id="importMask">
  <div class="dialog">
    <h3>批量导入问答对</h3>
    <label>目标项目(可选,数据自带 projectId/projectPath 时优先)</label>
    <select id="importProject" style="width:100%"><option value="">(由数据自带)</option></select>
    <label>数据(JSON 数组,或导出文件的 entries 字段)</label>
    <textarea id="importData" placeholder="[{ &quot;question&quot;: &quot;...&quot;, &quot;answer&quot;: &quot;...&quot;, &quot;time&quot;: 1710000000000, &quot;projectPath&quot;: &quot;C:\\projects\\a&quot; }]"></textarea>
    <div class="hint">每条必须含 question、answer、time(毫秒时间戳或 ISO 字符串)。可直接选择文件:</div>
    <input type="file" id="importFile" accept=".json,application/json">
    <div class="actions">
      <button id="importCancel">取消</button>
      <button class="primary" id="importConfirm">导入</button>
    </div>
  </div>
</div>

<script>
'use strict';
var API = '/memory-db-admin/api';
var state = { project: 'all', q: '', from: null, to: null, page: 1, pageSize: 20, total: 0, entries: [], projects: [] };

function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function fmtTime(ms) { if (!ms) return '-'; try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return String(ms); } }
function fmtTimeS(ms) { if (!ms) return '-'; var d = new Date(ms); var p = function (n) { return n < 10 ? '0' + n : '' + n; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); }
function msg(text, isErr) { var el = $('msg'); el.textContent = text; el.className = isErr ? 'error msg' : 'ok msg'; if (text) setTimeout(function () { el.textContent = ''; }, 4000); }
function setMsg(t, e) { msg(t, e); }

function qs() {
  var s = 'project=' + encodeURIComponent(state.project);
  if (state.q) s += '&q=' + encodeURIComponent(state.q);
  if (state.from) s += '&from=' + state.from;
  if (state.to) s += '&to=' + state.to;
  s += '&page=' + state.page + '&pageSize=' + state.pageSize;
  return s;
}

function loadProjects() {
  return fetch(API + '/projects').then(function (r) { return r.json(); }).then(function (d) {
    state.projects = d.projects || [];
    var sel = $('project');
    var cur = sel.value || 'all';
    sel.innerHTML = '<option value="all">全部项目</option>';
    state.projects.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.workspaceId;
      o.textContent = p.title + ' (' + p.count + ')';
      sel.appendChild(o);
    });
    sel.value = cur;
    var addSel = $('addProject');
    addSel.innerHTML = '';
    state.projects.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.workspaceId;
      o.textContent = p.title;
      addSel.appendChild(o);
    });
    var impSel = $('importProject');
    impSel.innerHTML = '<option value="">(由数据自带)</option>';
    state.projects.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.workspaceId;
      o.textContent = p.title;
      impSel.appendChild(o);
    });
    var total = state.projects.reduce(function (s, p) { return s + p.count; }, 0);
    var enabled = state.projects.filter(function (p) { return p.enabled; }).length;
    $('stats').innerHTML = '<span>项目 <b>' + state.projects.length + '</b></span><span>已开启 <b>' + enabled + '</b></span><span>记忆条目 <b>' + total + '</b></span>';
    renderProjectCard();
  });
}

function renderProjectCard() {
  var el = $('projectCard');
  if (state.project === 'all') {
    el.innerHTML = '选择一个项目查看详情;开关与清空仅对单个项目生效;标题变更历史在下方面板显示。';
    return;
  }
  var p = state.projects.find(function (x) { return x.workspaceId === state.project; });
  if (!p) { el.innerHTML = ''; return; }
  el.innerHTML = '<div><b>' + esc(p.title) + '</b> <span class="tag">' + esc(p.path) + '</span></div>' +
    '<div>状态: <span class="badge' + (p.enabled ? '' : ' off') + '">' + (p.enabled ? '已开启' : '已关闭') + '</span></div>' +
    '<div>条目 <b>' + p.count + '</b> 条</div>' +
    '<div>最早 ' + fmtTime(p.firstTime) + '<br>最新 ' + fmtTime(p.lastTime) + '</div>' +
    '<div class="tag">' + esc(p.dbFile) + '</div>' +
    '<button id="toggleProjBtn">' + (p.enabled ? '关闭该项目' : '开启该项目') + '</button>';
  var btn = $('toggleProjBtn');
  if (btn) btn.onclick = function () {
    fetch(API + '/project-toggle', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: p.workspaceId, enabled: !p.enabled }) })
      .then(function (r) { return r.json(); }).then(function (d) {
        setMsg(d.ok ? '已' + (d.enabled ? '开启' : '关闭') + ' ' + p.title : d.reason, !d.ok);
        loadProjects().then(loadEntries);
      });
  };
}

function loadEntries() {
  return fetch(API + '/entries?' + qs()).then(function (r) { return r.json(); }).then(function (d) {
    if (!d.ok) { setMsg(d.reason || '加载失败', true); return; }
    state.total = d.total;
    state.entries = d.entries || [];
    renderTable();
  }).catch(function (e) { setMsg('加载失败: ' + e, true); });
}

function renderTable() {
  var tbody = $('tbody');
  tbody.innerHTML = '';
  if (state.entries.length === 0) { $('empty').style.display = 'block'; } else { $('empty').style.display = 'none'; }
  state.entries.forEach(function (en) {
    var tr = document.createElement('tr');
    tr.innerHTML =
      '<td><input type="checkbox" class="sel" data-id="' + esc(en.id) + '" data-proj="' + esc(en.projectId) + '"></td>' +
      '<td class="time">' + fmtTime(en.time) + '</td>' +
      '<td class="proj"><span class="badge">' + esc(en.projectTitle || en.projectPath) + '</span></td>' +
      '<td><div class="cell" title="' + esc(en.sessionTitle || '') + '">' + (en.sessionTitle ? esc(en.sessionTitle) : '-') + '</div></td>' +
      '<td><div class="cell" title="' + esc(en.question) + '">' + esc(en.question) + '</div></td>' +
      '<td><div class="cell" title="' + esc(en.answer) + '">' + esc(en.answer) + '</div></td>' +
      '<td><button class="danger del" data-id="' + esc(en.id) + '" data-proj="' + esc(en.projectId) + '">删除</button></td>';
    tbody.appendChild(tr);
  });
  var pageCount = Math.max(1, Math.ceil(state.total / state.pageSize));
  $('pageInfo').textContent = '第 ' + state.page + ' / ' + pageCount + ' 页,共 ' + state.total + ' 条';
  $('prevBtn').disabled = state.page <= 1;
  $('nextBtn').disabled = state.page >= pageCount;
  $('selAll').checked = false;
  updateBulk();
  Array.prototype.forEach.call(document.querySelectorAll('.del'), function (b) {
    b.onclick = function () {
      var id = b.getAttribute('data-id');
      var proj = b.getAttribute('data-proj');
      if (!confirm('确定删除这条问答记录?')) return;
      fetch(API + '/entries', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deletes: [{ projectId: proj, id: id }] }) })
        .then(function (r) { return r.json(); }).then(function (d) {
          setMsg(d.ok ? '已删除 ' + d.removed + ' 条' : d.reason, !d.ok);
          loadEntries();
        });
    };
  });
}

// 标题变更历史面板:优雅表达「会话 abc 于 时间 变更为 def」
function loadTitles() {
  if (state.project === 'all') { $('titlePanel').style.display = 'none'; return; }
  fetch(API + '/titles?project=' + encodeURIComponent(state.project)).then(function (r) { return r.json(); }).then(function (d) {
    var list = d && d.ok ? (d.titles || []) : [];
    var panel = $('titlePanel');
    var box = $('titleList');
    if (list.length === 0) { panel.style.display = 'none'; return; }
    panel.style.display = 'block';
    var html = '';
    list.forEach(function (t) {
      var hist = t.history || [];
      html += '<div class="title-item">';
      html += '<div class="cur">' + esc(t.sessionTitle || '(未命名)') + ' <span class="tag">' + esc(t.sessionId) + '</span></div>';
      if (hist.length > 1) {
        html += '<div class="hist"><span class="t">·</span>初始标题:「' + esc(hist[0].title) + '」</div>';
        for (var i = 1; i < hist.length; i++) {
          html += '<div class="hist"><span class="t">·</span>' + fmtTimeS(hist[i].at) + ' 变更为:「' + esc(hist[i].title) + '」</div>';
        }
      } else if (hist.length === 1) {
        html += '<div class="hist"><span class="t">·</span>标题: ' + esc(hist[0].title) + ' @ ' + fmtTimeS(hist[0].at) + '</div>';
      }
      html += '</div>';
    });
    box.innerHTML = html;
  }).catch(function (e) { $('titlePanel').style.display = 'none'; });
}

function updateBulk() {
  var sels = document.querySelectorAll('.sel:checked');
  $('bulk').style.display = sels.length ? 'flex' : 'none';
  $('selCount').textContent = '已选 ' + sels.length + ' 条';
}

function collectSelected() {
  var out = [];
  Array.prototype.forEach.call(document.querySelectorAll('.sel:checked'), function (c) {
    out.push({ projectId: c.getAttribute('data-proj'), id: c.getAttribute('data-id') });
  });
  return out;
}

$('searchBtn').onclick = function () {
  state.project = $('project').value;
  state.q = $('q').value.trim();
  var f = $('from').value, t = $('to').value;
  state.from = f ? new Date(f).getTime() : null;
  state.to = t ? new Date(t).getTime() : null;
  state.page = 1;
  loadEntries();
  loadTitles();
};
$('resetBtn').onclick = function () {
  $('project').value = 'all'; $('q').value = ''; $('from').value = ''; $('to').value = '';
  state.project = 'all'; state.q = ''; state.from = null; state.to = null; state.page = 1;
  loadEntries();
  loadTitles();
};
$('prevBtn').onclick = function () { if (state.page > 1) { state.page--; loadEntries(); } };
$('nextBtn').onclick = function () {
  if (state.page < Math.ceil(state.total / state.pageSize)) { state.page++; loadEntries(); }
};
$('selAll').onchange = function () {
  Array.prototype.forEach.call(document.querySelectorAll('.sel'), function (c) { c.checked = $('selAll').checked; });
  updateBulk();
};
document.querySelector('#tbody').addEventListener('change', function (e) { if (e.target && e.target.classList && e.target.classList.contains('sel')) updateBulk(); });
$('bulkDelBtn').onclick = function () {
  var sels = collectSelected();
  if (!sels.length) return;
  if (!confirm('确定删除选中的 ' + sels.length + ' 条问答记录?')) return;
  fetch(API + '/entries', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deletes: sels }) })
    .then(function (r) { return r.json(); }).then(function (d) {
      setMsg(d.ok ? '已删除 ' + d.removed + ' 条' : d.reason, !d.ok);
      loadEntries();
    });
};
$('exportBtn').onclick = function () {
  state.project = $('project').value;
  state.q = $('q').value.trim();
  var f = $('from').value, t = $('to').value;
  state.from = f ? new Date(f).getTime() : null;
  state.to = t ? new Date(t).getTime() : null;
  window.location.href = API + '/export?' + qs();
};
$('dedupeBtn').onclick = function () {
  var scope = state.project === 'all' ? '全部项目' : state.projects.find(function (x) { return x.workspaceId === state.project; }).title;
  if (!confirm('按「问题+回答」完全相同去重(保留最早),范围: ' + scope + '。继续?')) return;
  fetch(API + '/dedupe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.project }) })
    .then(function (r) { return r.json(); }).then(function (d) {
      setMsg(d.ok ? '去重完成,删除 ' + d.removed + ' 条' : d.reason, !d.ok);
      loadProjects().then(loadEntries);
    });
};
$('clearBtn').onclick = function () {
  if (state.project === 'all') { setMsg('请先选择单个项目再清空', true); return; }
  var p = state.projects.find(function (x) { return x.workspaceId === state.project; });
  if (!confirm('确定清空项目「' + p.title + '」的全部 ' + p.count + ' 条记忆?此操作不可恢复!')) return;
  fetch(API + '/clear', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.project }) })
    .then(function (r) { return r.json(); }).then(function (d) {
      setMsg(d.ok ? '已清空 ' + d.removed + ' 条' : d.reason, !d.ok);
      loadProjects().then(loadEntries);
    });
};

// ---- 添加问答(必填校验) ----
$('addBtn').onclick = function () { openAdd(); };
$('addCancel').onclick = function () { $('addMask').classList.remove('open'); };
function openAdd() {
  if (state.projects.length === 0) { setMsg('没有可用项目', true); return; }
  var addSel = $('addProject');
  if (state.project !== 'all') addSel.value = state.project;
  var now = new Date();
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  $('addTime').value = now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate()) + 'T' + p(now.getHours()) + ':' + p(now.getMinutes());
  $('addQuestion').value = '';
  $('addAnswer').value = '';
  $('addMask').classList.add('open');
  updateAddButton();
}
function updateAddButton() {
  var ok = $('addProject').value !== '' && $('addQuestion').value.trim() !== '' && $('addAnswer').value.trim() !== '' && $('addTime').value !== '';
  $('addConfirm').disabled = !ok;
}
['addProject', 'addQuestion', 'addAnswer', 'addTime'].forEach(function (id) {
  $(id).addEventListener('input', updateAddButton);
  $(id).addEventListener('change', updateAddButton);
});
$('addConfirm').onclick = function () {
  var body = {
    projectId: $('addProject').value,
    question: $('addQuestion').value.trim(),
    answer: $('addAnswer').value.trim(),
    time: new Date($('addTime').value).getTime(),
  };
  fetch(API + '/entries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.json(); }).then(function (d) {
      if (d.ok) {
        setMsg('已添加 1 条');
        $('addMask').classList.remove('open');
        loadProjects().then(loadEntries);
      } else {
        setMsg(d.reason || '添加失败', true);
      }
    });
};

// ---- 批量导入 ----
$('importBtn').onclick = function () { $('importMask').classList.add('open'); $('importData').value = ''; $('importFile').value = ''; };
$('importCancel').onclick = function () { $('importMask').classList.remove('open'); };
$('importFile').onchange = function () {
  var file = $('importFile').files && $('importFile').files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () { $('importData').value = String(reader.result); };
  reader.readAsText(file, 'utf-8');
};
$('importConfirm').onclick = function () {
  var raw = $('importData').value.trim();
  if (!raw) { setMsg('请粘贴数据或选择文件', true); return; }
  var parsed;
  try { parsed = JSON.parse(raw); } catch (e) { setMsg('JSON 解析失败: ' + e.message, true); return; }
  var items = Array.isArray(parsed) ? parsed : (parsed.entries || null);
  if (!items || !items.length) { setMsg('没有可导入的数据', true); return; }
  fetch(API + '/entries/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: $('importProject').value, items: items }) })
    .then(function (r) { return r.json(); }).then(function (d) {
      if (d.ok) {
        setMsg('导入完成: 新增 ' + d.added + ' 条,跳过 ' + d.skipped + ' 条');
        $('importMask').classList.remove('open');
        loadProjects().then(loadEntries);
      } else {
        setMsg(d.reason || '导入失败', true);
      }
    });
};

// ---- 初始化 ----
loadProjects().then(loadEntries);
loadTitles();
</script>
</body>
</html>`

export const MemoryDbService = {
  name: 'dsh-memory-db',
  // 普通 Cordis 对象插件(不继承 Service、不 import cordis)
  inject: ['settings', 'workspaceRegistry', 'agents', 'webServer', 'timer'],

  async apply(ctx) {
    // ── dsh 版本兼容 ───────────────────────────────────────────────────────
    // dsh >= 0.1.7 的 @deepseek-ai/dsh-settings 移除了 register()/get()
    // (改为插件 static Config + 组合条目 id + volatile 字段)。
    // 本插件不追这套易变契约:settings 可用时照旧,否则开关状态落到一个
    // 普通 JSON 文件(跨版本稳定),插件的检索/注入/收集功能完全不受影响。
    const settingsApi = ctx.settings
    const hasSettingsRegister = !!(settingsApi && typeof settingsApi.register === 'function')
    const hasSettingsGet = !!(settingsApi && typeof settingsApi.get === 'function')
    const hasSettingsMutate = !!(settingsApi && typeof settingsApi.mutate === 'function')
    let settingsUsable = hasSettingsRegister && hasSettingsGet
    if (settingsUsable) {
      try {
        // schemastery 只有 0.1.x 的 settings.register 需要;动态 import 失败也不能
        // 影响插件激活(0.2.x 走文件开关)
        const mod = await import('@deepseek-ai/schemastery')
        const s = mod && mod.default ? mod.default : mod
        // 不设 default —— 未写入时 defaultEnabled 为 undefined,用于区分"未初始化"
        const memoryDbSettingsSchema = s.object({
          defaultEnabled: s.boolean(),
          projects: s.dict(s.boolean()),
        })
        ctx.settings.register(SETTINGS_NS, memoryDbSettingsSchema)
      } catch (e) {
        settingsUsable = false
        console.warn('[memory-db] settings.register failed (' + (e && e.message) + ') → switches use file storage')
      }
    } else {
      console.warn('[memory-db] settings.register/get unavailable (dsh >= 0.1.7?) → switches use file storage')
    }
    // 降级开关文件:<DSH_HOME>/dsh-memory-db-switches.json
    const SWITCH_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-memory-db-switches.json')
    function readSwitchFile() {
      try {
        const j = JSON.parse(readFileSync(SWITCH_FILE, 'utf8'))
        return {
          defaultEnabled: j && typeof j.defaultEnabled === 'boolean' ? j.defaultEnabled : undefined,
          projects: j && j.projects && typeof j.projects === 'object' && !Array.isArray(j.projects) ? j.projects : {},
        }
      } catch (e) {
        return { defaultEnabled: undefined, projects: {} }
      }
    }
    function writeSwitchFile(mutate) {
      try {
        const cur = readSwitchFile()
        const next = mutate(cur) || cur
        mkdirSync(dirname(SWITCH_FILE), { recursive: true })
        writeFileSync(SWITCH_FILE, JSON.stringify({ defaultEnabled: next.defaultEnabled, projects: next.projects || {} }, null, 2))
        return true
      } catch (e) {
        console.error('[memory-db] switch file write failed:', e)
        return false
      }
    }
    // 统一开关读取(settings 优先,不可用则读降级文件)
    function switchSnapshot() {
      if (settingsUsable) {
        try {
          const raw = ctx.settings.get(SETTINGS_NS)
          return {
            source: 'settings',
            defaultEnabled: raw && typeof raw.defaultEnabled === 'boolean' ? raw.defaultEnabled : undefined,
            projects: raw && typeof raw.projects === 'object' && raw.projects !== null ? raw.projects : {},
          }
        } catch (e) { /* fall through to file */ }
      }
      const f = readSwitchFile()
      return { source: 'file', defaultEnabled: f.defaultEnabled, projects: f.projects }
    }
    // 统一开关写入(path-addressed ops)
    async function applySwitchOps(ops) {
      if (settingsUsable && hasSettingsMutate) {
        try {
          await ctx.settings.mutate(SETTINGS_NS, ops)
          return true
        } catch (e) {
          debugLog('settings.mutate failed → file fallback: ' + (e && e.message))
        }
      }
      return writeSwitchFile((cur) => {
        for (const op of ops) {
          if (!op || op.op !== 'set' || !Array.isArray(op.path) || op.path.length === 0) continue
          const head = op.path[0]
          const key = op.path[1]
          if (head === 'defaultEnabled') cur.defaultEnabled = op.value === true
          else if (head === 'projects' && key !== undefined) {
            if (!cur.projects || typeof cur.projects !== 'object') cur.projects = {}
            cur.projects[key] = op.value === true
          }
        }
        return cur
      })
    }

    const PLUGIN = 'memory-db'
    // dsh 0.2.x 会话格式 v4:source.kind 必须是"产出方自己的 kind",v3 的
    // { kind:'plugin', plugin:'<name>' } 会被直接拒绝
    // (SessionFormatError: format v4 message requires a producer-owned source kind)。
    // 迁移器 producerKind() 对第三方插件的映射就是 'plugin:<name>'。
    const PLUGIN_KIND = 'plugin:' + PLUGIN
    const CONFIG_REL = '.dsh/memory-db/config.json'
    const DB_REL = '.dsh/memory-db/memory.json'
    const VERDICT_REL = '.dsh/memory-db/verdicts.json'
    // 分类器累积上下文(持久化):保证前缀跨重启/跨压缩逐字节稳定 → 持续命中 provider 前缀缓存
    const CLASSIFY_CTX_REL = '.dsh/memory-db/classify-ctx.json'
    const DEBUG_REL = '.dsh/memory-db/debug.log'
    const KEY_DEFAULT = '__default__'
    const DEFAULT_ENABLED = false
    const REFRESH_MS = 15000
    const CONFIG_TTL_MS = 10000
    const MAX_ENTRIES = 5000
    const STRIP_MIN = 30
    const DEBUG_MAX_LINES = 300
    const ADMIN_PATH = '/memory-db-admin'

    // ---- pkg-27 上下文优化: 预算常量 ----
    const CONTENT_RATIO = 0.6
    const BUDGET_RATIO = 0.2      // 标准注入上限（v0.5.4: 40% → 20%，给模型留更多工作空间）
    const ORIGINAL_RATIO = 0.15   // 标准注入原文段（v0.5.4: 20% → 15%）
    const SUMMARY_RATIO = 0.05    // 标准注入摘要段目标（v0.5.4: 20% → 5%）
    const SINGLE_RATIO = 0.05
    const SAFETY_MARGIN = 0.12
    const DEFAULT_CONTEXT_WINDOW = 32768
    const DEFAULT_MAX_TOKENS = 2048
    const SYSTEM_PROMPT_EST = 4000
    // 腾空间压缩的最小间隔:同一项目 60s 内不重复压缩,避免反复重排历史击穿前缀缓存
    const COMPACT_MIN_INTERVAL_MS = 60000

    // ---- pkg-28 分类器常量 ----
    const CLASSIFY_TIMEOUT_MS = 12000
    const CLASSIFY_POLL_MS = 300
    const CLASSIFY_ROUNDS = 10
    // 滚动条件二:累积满这么多轮对话即滚动(即使字符没超)
    const CLASSIFIER_ROLL_AFTER_ROUNDS = 150
    // 滚动后保留的最近轮次(加上当前问题 = "系统提示 + 4 + 1")
    const CLASSIFIER_KEEP_ROUNDS = 4
    // 分类器输入上限:跟随模型窗口动态计算(约占 35%),并留硬上限防内存爆
    const CLASSIFY_INPUT_RATIO = 0.35
    const CLASSIFY_INPUT_HARD_CAP = 400000
    const CLASSIFY_INPUT_FALLBACK_CAP = 24000
    // subagent 模式:每 150 次判定重建分类器,等价于"抛弃前 146 次,只留最近 4 次 + 重申规则"
    const CLASSIFIER_ROLLING_LIMIT = 150
    const CLASSIFIER_LABEL = "memory-db 话题分类器"
    // 分类通道:'inline'(默认) = 主模型隐身调用,零子代理、零完成通知、零额外回合;
    // 'subagent' = 常驻分类子代理(成本低但每次判定结算都会给父会话发一条 runtime 通知,
    //   通知到达空闲父会话会额外触发一次模型请求,反而更贵)
    const CLASSIFIER_MODE = 'inline'

    const workspaces = []
    const enabled = new Map()
    const states = new Map()
    const configCache = new Map()
    const pendingTurns = new Map()
    const surfaced = new Map()
    const debugChains = new Map()
    let debugRoot = null
    let wsSnapshot = ''
    let msgCounter = 0
    let refreshing = false
    const stats = new Map()

    const classifierBySession = new Map()
    // 已弃用的分类器 id（不可用或被污染）——不再复用，强制新建
    const classifierBlacklist = new Set()
    const classifierChildIds = new Set()
    // v0.6.12: 新 API startActivation 返回的句柄（childId → activation），
    // 用于按 child 精确释放（dispose 只释放该子代理，不动树内其他成员）
    const classifierActivations = new Map()
    const compactState = new Map()
    let classifierProviderName = null

    const fs = ctx.get('fs')
    const workspaceRegistry = ctx.get('workspaceRegistry')
    const sessionQuery = ctx.get('sessionQuery')
    const sessionsSvc = ctx.get('sessions')
    const agents = ctx.get('agents')
    const systemPrompt = ctx.get('systemPrompt')
    const storageDomain = ctx.get('storageDomain')
    const webServer = ctx.get('webServer')
    const subprocess = ctx.get('subprocess')

    // ── 多实例部署 ──────────────────────────────────────────────────────────
    // 同一台机器可能同时跑多个实例(3080/3081...)。管理页 URL 必须跟随当前
    // 实例实际监听的端口,不能写死 3080,否则提示文本会把用户导到别的实例。
    function adminUrl() {
      const host = webServer && typeof webServer.host === 'string' && webServer.host ? webServer.host : '127.0.0.1'
      const port = webServer && typeof webServer.port === 'number' && webServer.port > 0 ? webServer.port : 3080
      return 'http://' + host + ':' + port + ADMIN_PATH
    }
    // debug.log 按项目目录共享;多实例写同一项目时用端口前缀区分来源
    function instanceTag() {
      try {
        if (webServer && typeof webServer.port === 'number' && webServer.port > 0) return 'p' + webServer.port
      } catch (e) { /* ignore */ }
      return ''
    }
    const sessionTitle = ctx.get('sessionTitle')
    const llm = ctx.get('llm')
    const subagents = ctx.get('subagents')
    const compaction = ctx.get('compaction')

    let table = null
    let openError = null
    if (storageDomain !== undefined) {
      try {
        const passthrough = { parse: (v) => v, safeParse: (v) => ({ success: true, data: v }) }
        const domain = await storageDomain.open({
          name: 'memory_db',
          version: 1,
          tables: { projects: { valueSchema: passthrough } },
        })
        table = domain.table('projects')
        let closed = false
        ctx.effect(() => () => {
          if (closed) return
          closed = true
          domain.close().catch(() => {})
        })
      } catch (error) {
        openError = error instanceof Error ? error.message : String(error)
        console.error('[memory-db] storage domain unavailable: ' + openError)
      }
    } else {
      openError = 'storageDomain service not mounted'
    }
    // 旧配置回退(storageDomain memory_db 域 + 项目 config.json)——静态版迁移期兼容
    const legacyEnabled = async (workspaceId, wpath) => {
      if (table !== null) {
        const rec = workspaceId !== undefined ? table.get(workspaceId) : undefined
        if (rec !== undefined && typeof rec.enabled === 'boolean') return rec.enabled
        const def = table.get(KEY_DEFAULT)
        if (def !== undefined && typeof def.enabled === 'boolean') return def.enabled
      }
      if (wpath !== undefined) {
        const cfg = await readConfig(wpath)
        if (cfg.exists && typeof cfg.enabled === 'boolean') return cfg.enabled
      }
      return undefined
    }
    // 开关解析:settings.yaml 优先,未设置时回退旧配置
    const tableEnabled = async (workspaceId, wpath) => {
      const snap = switchSnapshot()
      const projects = snap.projects || {}
      if (workspaceId !== undefined && typeof projects[workspaceId] === 'boolean') return projects[workspaceId]
      if (typeof snap.defaultEnabled === 'boolean') return snap.defaultEnabled
      return await legacyEnabled(workspaceId, wpath)
    }
    const readDefaultEnabled = async () => {
      const d = await tableEnabled(undefined, undefined)
      return d === undefined ? DEFAULT_ENABLED : d
    }
    // 首启迁移:settings 未初始化时,把旧开关(storageDomain memory_db 表 + 项目 config.json)写入 settings.yaml
    async function migrateLegacySettings() {
      try {
        const snap = switchSnapshot()
        const projects = snap.projects || {}
        if (typeof snap.defaultEnabled === 'boolean') return
        if (Object.keys(projects).length > 0) return
        const ops = []
        if (table !== null) {
          const def = table.get(KEY_DEFAULT)
          if (def !== undefined && typeof def.enabled === 'boolean') ops.push({ op: 'set', path: ['defaultEnabled'], value: def.enabled })
        }
        for (const w of workspaces) {
          let v
          if (table !== null) {
            const rec = table.get(w.id)
            if (rec !== undefined && typeof rec.enabled === 'boolean') v = rec.enabled
          }
          if (v === undefined) {
            const cfg = await readConfig(w.path)
            if (cfg.exists && typeof cfg.enabled === 'boolean') v = cfg.enabled
          }
          if (v !== undefined) ops.push({ op: 'set', path: ['projects', w.id], value: v })
        }
        if (ops.length > 0) {
          await applySwitchOps(ops)
          debugLog('migrated legacy switches: ' + ops.length + ' ops')
        }
      } catch (e) {
        debugLog('legacy migration failed: ' + (e && e.message))
      }
    }

    function writePolicy(wpath) {
      return { mode: 'workspace-write', workspaceRoot: wpath }
    }
    // ---- v0.6.12 凭据脱敏(扩展) ----
    // 动机:贴进对话的凭据(表格形式的密码/密钥/token 等)此前只有 v0.6.4 的"已知前缀"规则,
    // 会经分类器输入、verdicts.json 的 input/raw、debug.log 泄漏给模型与磁盘。现分三层:
    // R1 已知前缀 token(github_pat_/gh?_/sk-/AKIA/xox*)——保留
    // R2 带标签键值:标签(password/passwd/pwd/secret/token/api[_-]?key/access[_-]?key/
    //    secret[_-]?key/access[_-]?token/private[_-]?key/client[_-]?secret/credential/
    //    密钥/密码/令牌/口令/凭据/凭证)+ 分隔符(: = 全角冒号)+ 值;支持 JSON 引号形式
    //    ("password": "…")与 Markdown 表格单元格(| 密码 | … |);另覆盖 Authorization: Bearer <token>。
    //    值本身已是占位符(**、xxxx、[已脱敏]、null、--- 等)时不重复处理;
    //    表格值须为"类密钥"ASCII 形态(≥4 字符且含字母)才脱敏——中文内容/分隔符/纯数字(会计表格)不动。
    // R3 高熵独立串——判定条件(须同时满足):
    //    a) [A-Za-z0-9_-] 连续段且长度 ≥24;b) 同时含字母与数字;
    //    c) 香农熵 ≥4.0 bits/char,且满足其一:含大小写混合(随机 token 的典型特征),
    //       或全小写但熵 ≥4.5(实测:会话 ID/文件名/路径/slug 等全小写段熵 ≤4.42,
    //       而随机 token 即便全小写通常 ≥4.6——以此区分会话 ID 误伤与真 token);
    //    d) 排除长度 32/40/64 的纯十六进制(MD5/SHA-1/SHA-256 ID)与规范 UUID(8-4-4-4-12);
    //    e) 排除紧邻其前为 /:@.(URL 路径/邮箱/文件名上下文)及紧邻其后为 . 或 /(防文件名/路径误伤);
    //    f) 排除紧随 ssh-ed25519/ssh-rsa/ssh-ecdsa/ssh-dss 之后的 base64 段(SSH 公钥不是凭据)。
    // 已知局限:含 +/= 的 base64 串会在这些字符处断开,不足 24 位的段不处理;
    // 无标签、无熵结构的裸短密钥(如单独的 'hunter2')规则无法识别——此类值应入库前人工清理。
    const SECRET_LABELS = 'password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|accesskey|secret[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|credential|密钥|密码|令牌|口令|凭据|凭证'
    const REDACT_MARK = '[REDACTED]'
    const PLACEHOLDER_VALUE = /^\s*(?:\*{2,}|x{3,}|X{3,}|…|\.{2,}|[-:]{2,}|[【\[（(][^\]）)】]*[】\]）)]|REDACTED|已脱敏|已隐藏|已省略|省略|none|null|undefined|true|false|无|未知|待填)\s*$/i
    const LABELED_KV_RE = new RegExp('(?<![A-Za-z0-9_])(["\'`]?\\s*(?:' + SECRET_LABELS + ')["\'`]?\\s*[:：=]\\s*["\'`]?)([A-Za-z0-9_\\-.+/=@#%]{4,})', 'gi')
    const LABELED_TABLE_RE = new RegExp('(\\|\\s*(?:' + SECRET_LABELS + ')\\s*\\|\\s*)([^|]{2,}?)(\\s*\\|)', 'gi')
    const BEARER_RE = /((?:authorization|授权)\s*["']?\s*[:：]\s*["']?(?:bearer\s+)?)([A-Za-z0-9._~+\/=-]{16,})/gi
    const SECRET_PATTERNS = [
      /github_pat_[A-Za-z0-9_]{20,}/g,
      /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
      /\bsk-[A-Za-z0-9_-]{20,}\b/g,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    ]
    const HIGH_ENTROPY_RE = /(?<![A-Za-z0-9_.\/:@-])[A-Za-z0-9_-]{24,}(?![./])/g
    function shannonEntropy(s) {
      const freq = new Map()
      for (const ch of s) freq.set(ch, (freq.get(ch) || 0) + 1)
      let h = 0
      for (const c of freq.values()) { const p = c / s.length; h -= p * Math.log2(p) }
      return h
    }
    function redactHighEntropy(v) {
      return v.replace(HIGH_ENTROPY_RE, (run, offset, str) => {
        if (!/[A-Za-z]/.test(run) || !/[0-9]/.test(run)) return run
        if (/^[0-9a-fA-F]+$/.test(run) && (run.length === 32 || run.length === 40 || run.length === 64)) return run
        if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(run)) return run
        // SSH 公钥的 base64 段不是凭据(公钥本就要分发)——排除,避免误伤
        const before = typeof str === 'string' && typeof offset === 'number' ? str.slice(Math.max(0, offset - 16), offset) : ''
        if (/ssh-(?:ed25519|rsa|ecdsa|dss)\s+$/.test(before)) return run
        const ent = shannonEntropy(run)
        if (ent < 4.0) return run
        // 全小写段(会话 ID/文件名/slug 的典型形态)只在熵很高时才处理;混合大小写按随机 token 处理
        const hasMixCase = /[a-z]/.test(run) && /[A-Z]/.test(run)
        if (!hasMixCase && ent < 4.5) return run
        return REDACT_MARK
      })
    }
    function redactSecrets(v) {
      if (typeof v !== 'string' || v.length === 0) return v
      let out = v
      for (const re of SECRET_PATTERNS) out = out.replace(re, REDACT_MARK)
      out = out.replace(LABELED_KV_RE, (m, head, val) => (PLACEHOLDER_VALUE.test(val) ? m : head + REDACT_MARK))
      // v0.6.12 误伤控制:表格值须为"类密钥"ASCII 形态(≥4 字符且含字母)才脱敏——
      // 中文内容、表格分隔符(---)、纯数字(会计/造价表格常见)一律不动
      out = out.replace(LABELED_TABLE_RE, (m, head, val, tail) => {
        const v = val.trim()
        if (PLACEHOLDER_VALUE.test(v)) return m
        if (!/^[A-Za-z0-9_\-./=@#%+&]{4,}$/.test(v) || !/[A-Za-z]/.test(v)) return m
        return head + REDACT_MARK + tail
      })
      out = out.replace(BEARER_RE, (m, head, val) => (PLACEHOLDER_VALUE.test(val) ? m : head + REDACT_MARK))
      out = redactHighEntropy(out)
      return out
    }
    function debugLog(line) {
      try {
        // v0.6.12:日志行(控制台与 debug.log 同源)统一脱敏
        line = redactSecrets(String(line))
        console.log('[memory-db] ' + line)
        if (!fs || !debugRoot) return
        const prev = debugChains.get('debug') ?? Promise.resolve()
        const chain = prev.then(async () => {
          const target = await fs.resolve(joinPath(debugRoot, DEBUG_REL))
          const info = await fs.stat(target).catch(() => undefined)
          let existing = info ? await fs.readText(target).catch(() => '') : ''
          const lines = existing.split('\n')
          if (lines.length > DEBUG_MAX_LINES) existing = lines.slice(lines.length - DEBUG_MAX_LINES).join('\n')
          const stamp = new Date().toISOString()
          const tag = instanceTag()
          await fs.writeText(target, (existing ? existing + '\n' : '') + '[' + stamp + '] ' + (tag ? '[' + tag + '] ' : '') + line, undefined, undefined, writePolicy(debugRoot))
        }).catch((e) => { console.error('memory-db debug write failed:', e) })
        debugChains.set('debug', chain)
      } catch (e) { /* ignore */ }
    }

    function joinPath(root, rel) {
      return String(root).replace(/[\\/]+$/, '') + '/' + rel
    }
    function keyOf(en) {
      return en && en.sessionId && en.turn !== undefined
        ? en.sessionId + ':' + en.turn
        : 'id:' + (en && en.id)
    }
    function textOf(content) {
      if (!Array.isArray(content)) return ''
      const parts = []
      for (const b of content) {
        if (b && b.type === 'text' && typeof b.text === 'string' && b.text) parts.push(b.text)
      }
      return parts.join('\n').trim()
    }
    function iso(ms) {
      try {
        const d = new Date(ms)
        const p = (n) => (n < 10 ? '0' + n : '' + n)
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
          ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      } catch (e) { return String(ms) }
    }
    function clampInt(v, min, max, dflt) {
      return Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : dflt
    }
    function workspaceFor(cwd) {
      if (typeof cwd !== 'string' || !cwd) return undefined
      let best
      for (const w of workspaces) {
        if (cwd === w.path || cwd.startsWith(w.path + '/') || cwd.startsWith(w.path + '\\')) {
          if (!best || w.path.length > best.path.length) best = w
        }
      }
      return best ? best.path : undefined
    }
    // 仅主会话生效:子代理会话(origin='subagent' 或 delegationDepth>0)不参与
    // 分类判定 / 记忆注入 / 问答收集 / 工作流提示段 —— 避免在功能性子代理身上重复生效
    function isSubagentSession(session) {
      try {
        const header = session && session.header
        if (!header) return false
        if (header.origin === 'subagent') return true
        if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return true
        return false
      } catch (e) {
        return false
      }
    }
    function ensureState(wpath) {
      let s = states.get(wpath)
      if (!s) {
        s = { backfilled: false, db: null, writeChain: Promise.resolve() }
        states.set(wpath, s)
      }
      return s
    }
    function wsById(id) {
      return workspaces.find((w) => w.id === id)
    }
    // 会话标题演变文本(优雅表达;无演变返回 null)
    function titleEvolutionText(db, sessionId) {
      const hist = db && db.titleHistory ? db.titleHistory.get(sessionId) : undefined
      if (!hist || hist.length <= 1) return null
      const parts = []
      parts.push('初始「' + hist[0].title + '」')
      for (let i = 1; i < hist.length; i++) {
        parts.push(iso(hist[i].at) + ' 变更为「' + hist[i].title + '」')
      }
      return '该会话标题变更历史: ' + parts.join('; ')
    }

    async function readConfig(wpath) {
      const out = { exists: false, enabled: false, backfilled: false, purposeMode: true }
      try {
        if (!fs) return out
        const target = await fs.resolve(joinPath(wpath, CONFIG_REL))
        const info = await fs.stat(target)
        if (!info) return out
        out.exists = true
        const raw = await fs.readText(target)
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (parsed.enabled === true) out.enabled = true
          if (parsed.backfilled === true) out.backfilled = true
          if (parsed.purposeMode === false) out.purposeMode = false
          if (parsed.classifierMode === 'subagent' || parsed.classifierMode === 'inline') out.classifierMode = parsed.classifierMode
        }
      } catch (e) { /* ignore */ }
      return out
    }
    async function purposeModeEnabled(wpath) {
      try { const cfg = await readConfig(wpath); return cfg.purposeMode !== false } catch { return true }
    }
    // 分类通道:每项目可切 inline / subagent(便于实测成本与判定质量)
    async function classifierModeFor(wpath) {
      try {
        const cfg = await readConfig(wpath)
        return cfg.classifierMode === 'subagent' ? 'subagent' : 'inline'
      } catch { return 'inline' }
    }
    async function writeConfig(wpath, cfg) {
      if (!fs) return
      const target = await fs.resolve(joinPath(wpath, CONFIG_REL))
      // 仅在显式提供 enabled 时写入 —— 静态版的真实开关在 settings.yaml / storage 域,
      // 项目内 config.json 的 enabled 只是旧版回退值,留着会误导排查
      const out = { backfilled: cfg.backfilled === true }
      if (typeof cfg.enabled === 'boolean') out.enabled = cfg.enabled
      if (typeof cfg.purposeMode === 'boolean') out.purposeMode = cfg.purposeMode
      if (cfg.classifierMode === 'inline' || cfg.classifierMode === 'subagent') out.classifierMode = cfg.classifierMode
      await fs.writeText(target, JSON.stringify(out, null, 2), undefined, undefined, writePolicy(wpath))
    }
    // 开关实际生效来源(排查用:避免被项目内失效的 config.json 误导)
    async function enabledSource(wpath) {
      try {
        const ws = workspaces.find((w) => w.path === wpath)
        const snap = switchSnapshot()
        const projects = snap.projects || {}
        const label = snap.source === 'settings' ? 'settings.yaml' : 'dsh-memory-db-switches.json'
        if (ws && typeof projects[ws.id] === 'boolean') return label + '(项目)'
        if (typeof snap.defaultEnabled === 'boolean') return label + '(默认)'
        if (table !== null) {
          if (ws && table.get(ws.id) !== undefined) return 'storage:memory_db(项目,旧)'
          if (table.get(KEY_DEFAULT) !== undefined) return 'storage:memory_db(默认,旧)'
        }
        const cfg = await readConfig(wpath)
        if (cfg.exists && typeof cfg.enabled === 'boolean') return 'config.json(旧,回退)'
        return '内置默认'
      } catch (e) { return 'unknown' }
    }
    // 清理项目内 config.json 中已废弃的 enabled 字段(仅当 settings 已有权威决定时)
    async function deprecateLegacyConfigField(wpath) {
      try {
        const cfg = await readConfig(wpath)
        if (!cfg.exists || typeof cfg.enabled !== 'boolean') return
        const snap = switchSnapshot()
        const projects = snap.projects || {}
        const ws = workspaces.find((w) => w.path === wpath)
        const hasDecision = (ws && typeof projects[ws.id] === 'boolean') || (typeof snap.defaultEnabled === 'boolean')
        if (!hasDecision) return
        await writeConfig(wpath, { backfilled: cfg.backfilled, purposeMode: cfg.purposeMode, classifierMode: cfg.classifierMode })
        debugLog('legacy config.json enabled field removed: ' + wpath)
      } catch (e) { /* ignore */ }
    }
    async function loadDb(wpath) {
      const state = ensureState(wpath)
      if (state.db) return state.db
      let entries = []
      let titleHistoryRaw = {}
      try {
        if (fs) {
          const target = await fs.resolve(joinPath(wpath, DB_REL))
          state.dbPath = target
          const info = await fs.stat(target)
          if (info) {
            const raw = await fs.readText(target)
            const parsed = JSON.parse(raw)
            if (parsed && Array.isArray(parsed.entries)) entries = parsed.entries
            if (parsed && parsed.titleHistory && typeof parsed.titleHistory === 'object' && !Array.isArray(parsed.titleHistory)) {
              titleHistoryRaw = parsed.titleHistory
            }
          }
        }
      } catch (e) { entries = [] }
      const keys = new Set()
      for (const en of entries) keys.add(keyOf(en))
      const titleHistory = new Map()
      for (const sid of Object.keys(titleHistoryRaw)) {
        if (Array.isArray(titleHistoryRaw[sid])) titleHistory.set(sid, titleHistoryRaw[sid])
      }
      // 判定对话流:跨进程重启保留(v0.5.7)
      await loadVerdictsOnce(wpath)
      state.db = { entries, keys, titleHistory, sessionTitles: new Map() }
      return state.db
    }
    // 判定记录文件只在进程内首次需要时读取一次
    async function loadVerdictsOnce(wpath) {
      const state = ensureState(wpath)
      if (state.verdictsLoaded) return
      state.verdictsLoaded = true
      try {
        if (!fs) return
        const vt = await fs.resolve(joinPath(wpath, VERDICT_REL))
        const vinfo = await fs.stat(vt)
        if (vinfo) {
          const vparsed = JSON.parse(await fs.readText(vt))
          if (Array.isArray(vparsed) && vparsed.length > 0) state.verdicts = vparsed.slice(-10)
        }
      } catch { /* ignore */ }
    }
    // 判定记录落盘(去抖:同一内容不重复写)
    function queueSaveVerdicts(wpath) {
      const state = ensureState(wpath)
      const vs = state.verdicts || []
      if (vs.length === 0) return
      const snapshot = redactSecrets(JSON.stringify(vs))
      if (state.verdictSaved === snapshot) return
      state.verdictChain = (state.verdictChain || Promise.resolve()).then(async () => {
        if (!fs) return
        const target = await fs.resolve(joinPath(wpath, VERDICT_REL))
        await fs.writeText(target, snapshot, undefined, undefined, writePolicy(wpath))
        state.verdictSaved = snapshot
      }).catch((e) => { debugLog('verdicts save failed: ' + (e && e.message)) })
    }
    function queueSave(wpath) {
      const state = ensureState(wpath)
      state.rev = (state.rev || 0) + 1
      state.writeChain = state.writeChain.then(async () => {
        if (!fs || !state.db) return
        const target = await fs.resolve(joinPath(wpath, DB_REL))
        const th = {}
        for (const [sid, arr] of state.db.titleHistory) th[sid] = arr
        await fs.writeText(target, redactSecrets(JSON.stringify({ version: 1, entries: state.db.entries, titleHistory: th }, null, 2)), undefined, undefined, writePolicy(wpath))
      }).catch((e) => { console.error('memory-db save failed:', e); debugLog('save failed: ' + e.message) })
    }
    function trimDb(state) {
      if (!state.db || state.db.entries.length <= MAX_ENTRIES) return
      const sorted = [...state.db.entries].sort((a, b) => (a.time || 0) - (b.time || 0))
      const cut = sorted.slice(0, state.db.entries.length - MAX_ENTRIES)
      const cutSet = new Set(cut)
      state.db.entries = state.db.entries.filter((en) => !cutSet.has(en))
      for (const en of cut) state.db.keys.delete(keyOf(en))
      debugLog('trimmed ' + cut.length + ' oldest entries')
    }

    // 会话标题事件:更新演变链 + 该会话全部条目 sessionTitle 同步为最新标题
    async function handleTitleEvent(wpath, sessionId, event) {
      const db = await loadDb(wpath)
      const title = event && event.data && typeof event.data.title === 'string' ? event.data.title : ''
      if (!title) return
      const cur = db.sessionTitles.get(sessionId)
      if (cur && cur.title === title) {
        db.sessionTitles.set(sessionId, { title, at: event.time })
        return
      }
      const hist = db.titleHistory.get(sessionId) || []
      hist.push({ title, at: event.time, seq: event.seq })
      db.titleHistory.set(sessionId, hist)
      db.sessionTitles.set(sessionId, { title, at: event.time })
      // 会话标题变化 => 该会话所有记录的会话标题随之更新
      let changed = false
      for (const en of db.entries) {
        if (en.sessionId === sessionId && en.sessionTitle !== title) {
          en.sessionTitle = title
          changed = true
        }
      }
      queueSave(wpath)
      if (changed) debugLog('title changed: ' + sessionId + ' -> ' + title + ' (updated ' + db.entries.filter((en) => en.sessionId === sessionId).length + ' entries)')
    }

    async function refreshProject(wpath) {
      const ws = workspaces.find((w) => w.path === wpath)
      const cfg = await readConfig(wpath)
      const state = ensureState(wpath)
      const prev = configCache.get(wpath)
      const wasEnabled = prev ? prev.enabled : false
      state.backfilled = cfg.backfilled
      const resolved = (await tableEnabled(ws ? ws.id : undefined, wpath)) ?? DEFAULT_ENABLED
      enabled.set(wpath, resolved)
      configCache.set(wpath, { enabled: resolved, at: Date.now() })
      if (resolved && (!wasEnabled || !cfg.backfilled)) {
        debugLog('refresh: enabling ' + wpath)
        backfill(wpath).catch((e) => debugLog('backfill trigger failed: ' + (e && e.message)))
      }
    }
    async function setProjectEnabled(wpath, enabledNow) {
      const ws = workspaces.find((w) => w.path === wpath)
      if (ws) {
        await applySwitchOps([{ op: 'set', path: ['projects', ws.id], value: enabledNow }])
      } else if (fs) {
        const cfg = await readConfig(wpath)
        cfg.enabled = enabledNow
        await writeConfig(wpath, cfg)
      }
      enabled.set(wpath, enabledNow)
      configCache.set(wpath, { enabled: enabledNow, at: Date.now() })
      const cfg2 = await readConfig(wpath)
      if (enabledNow && !cfg2.backfilled) {
        backfill(wpath).catch((e) => debugLog('backfill trigger failed: ' + (e && e.message)))
      }
      if (!enabledNow) {
        // 记忆库关闭 → 清除该项目的全部分类器子代理
        cleanupClassifiersForProject(wpath).catch((e) => debugLog('classifier cleanup trigger failed: ' + (e && e.message)))
      }
    }

    async function backfill(wpath) {
      try {
        const state = ensureState(wpath)
        await loadDb(wpath)
        if (!sessionQuery || !fs) { debugLog('backfill skip: sessionQuery=' + !!sessionQuery + ' fs=' + !!fs); return }
        const ws = workspaces.find((w) => w.path === wpath)
        if (!ws) { debugLog('backfill skip: workspace not found for ' + wpath); return }
        debugLog('backfill start: ' + wpath + ' sessions=' + ws.sessionIds.length)
        let count = 0
        let patched = false
        for (const sid of ws.sessionIds) {
          try {
            const snap = await sessionQuery.readSession(sid)
            const hdr = snap && snap.session ? snap.session : undefined
            if (hdr && (hdr.origin === 'subagent' || (typeof hdr.delegationDepth === 'number' && hdr.delegationDepth > 0))) {
              debugLog('backfill skip subagent session ' + sid)
              continue
            }
            const events = snap && Array.isArray(snap.events) ? snap.events : []
            debugLog('backfill session ' + sid + ' events=' + events.length)
            const titleChain = []
            for (const ev of events) {
              if (ev && ev.type === 'session/title' && ev.data && typeof ev.data.title === 'string') {
                titleChain.push({ title: ev.data.title, at: ev.time, seq: ev.seq })
              }
            }
            if (titleChain.length > 0) {
              state.db.titleHistory.set(sid, titleChain)
              const finalTitle = titleChain[titleChain.length - 1].title
              state.db.sessionTitles.set(sid, { title: finalTitle, at: titleChain[titleChain.length - 1].at })
              // 该会话全部条目 sessionTitle 统一为最终标题
              for (const en of state.db.entries) {
                if (en.sessionId === sid && en.sessionTitle !== finalTitle) {
                  en.sessionTitle = finalTitle
                  patched = true
                }
              }
            }
            let pend = null
            for (const ev of events) {
              if (!ev || typeof ev !== 'object') continue
              if (ev.type === 'turn/start') {
                pend = { turn: ev.data && ev.data.turn, question: '', answer: '', time: 0 }
                continue
              }
              if (!pend) continue
              if (ev.surfaceOp !== undefined && ev.surfaceOp !== 'append') continue
              if (ev.type === 'user/message') {
                const m = ev.data
                if (m && m.source && m.source.kind === 'user') {
                  const t = textOf(m.content)
                  if (t) pend.question = pend.question ? pend.question + '\n' + t : t
                }
              } else if (ev.type === 'assistant/message') {
                const m = ev.data && ev.data.message
                if (m && m.source && m.source.kind === 'model') {
                  const t = textOf(m.content)
                  if (t) { pend.answer = t; pend.time = ev.time }
                }
              } else if (ev.type === 'turn/end' && ev.data && ev.data.turn === pend.turn) {
                const q = (pend.question || '').trim()
                const a = (pend.answer || '').trim()
                if (q && a && pend.time) {
                  const finalTitle = titleChain.length > 0 ? titleChain[titleChain.length - 1].title : undefined
                  if (recordPair(wpath, sid, pend.turn, q, a, pend.time, finalTitle)) count++
                }
                pend = null
              }
            }
          } catch (e) {
            debugLog('backfill session failed ' + sid + ': ' + e.message)
          }
        }
        if (patched) queueSave(wpath)
        debugLog('backfill done: ' + wpath + ' recorded=' + count + ' patchedTitles=' + patched)
        const cfg = await readConfig(wpath)
        if (!cfg.backfilled) {
          await writeConfig(wpath, { enabled: cfg.enabled, backfilled: true }).catch((e) => debugLog('backfill flag write failed: ' + e.message))
        }
        ensureState(wpath).backfilled = true
      } catch (e) {
        debugLog('backfill crashed: ' + (e && e.message))
      }
    }
    async function refreshProjects() {
      if (refreshing) return
      refreshing = true
      try {
        if (workspaceRegistry) {
          workspaces.length = 0
          for (const w of workspaceRegistry.list()) {
            workspaces.push({ path: w.path, id: w.id, title: w.title, sessionIds: w.sessionIds })
          }
        }
        // 日志根目录优先跟随当前会话所属项目(便于按项目排查),取不到时用第一个开启的项目
        try {
          const initiator = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined
          const cwd = initiator && initiator.session && initiator.session.header ? initiator.session.header.cwd : undefined
          const picked = typeof cwd === 'string' ? workspaceFor(cwd) : undefined
          if (picked) debugRoot = picked
        } catch (e) { /* ignore */ }
        if (!debugRoot && workspaces.length > 0) {
          const active = workspaces.find((w) => enabled.get(w.path) === true)
          debugRoot = active ? active.path : workspaces[0].path
        }
        const snap = JSON.stringify(workspaces.map((w) => ({ path: w.path, sessions: w.sessionIds.length })))
        if (snap !== wsSnapshot) {
          wsSnapshot = snap
          debugLog('workspaces=' + snap)
        }
        for (const w of workspaces) await refreshProject(w.path)
      } catch (e) {
        debugLog('refresh crashed: ' + (e && e.message))
      } finally {
        refreshing = false
      }
    }
    async function isEnabledFresh(wpath) {
      const cached = configCache.get(wpath)
      if (cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.enabled
      const ws = workspaces.find((w) => w.path === wpath)
      const cfg = await readConfig(wpath)
      const state = ensureState(wpath)
      const prev = configCache.get(wpath)
      const wasEnabled = prev ? prev.enabled : false
      state.backfilled = cfg.backfilled
      const resolved = (await tableEnabled(ws ? ws.id : undefined, wpath)) ?? DEFAULT_ENABLED
      enabled.set(wpath, resolved)
      configCache.set(wpath, { enabled: resolved, at: Date.now() })
      if (resolved && (!wasEnabled || !cfg.backfilled)) {
        backfill(wpath).catch((e) => debugLog('backfill trigger failed: ' + (e && e.message)))
      }
      return resolved
    }
    function primeLiveSessions() {
      if (!sessionsSvc) return
      try {
        for (const s of sessionsSvc.list()) {
          const header = s && s.header
          if (!header) continue
          if (isSubagentSession(s)) continue
          const wpath = workspaceFor(header.cwd)
          if (!wpath || !enabled.get(wpath)) continue
          const state = ensureState(wpath)
          if (!state.db) continue
          // dsh >= 0.2: Session 没有 .events,统一走 sessionEvents() 适配器
          const events = sessionEvents(s)
          if (events.length === 0) continue
          let pend = null
          for (const ev of events) {
            if (!ev || typeof ev !== 'object') continue
            if (ev.type === 'session/title' && ev.data && typeof ev.data.title === 'string') {
              state.db.sessionTitles.set(header.id, { title: ev.data.title, at: ev.time })
              continue
            }
            if (ev.type === 'turn/start') {
              pend = { turn: ev.data && ev.data.turn, question: '', answer: '', time: 0 }
            } else if (pend && ev.type === 'user/message') {
              const m = ev.data
              if (m && m.source && m.source.kind === 'user') {
                const t = textOf(m.content)
                if (t) pend.question = pend.question ? pend.question + '\n' + t : t
              }
            } else if (pend && ev.type === 'assistant/message') {
              const m = ev.data && ev.data.message
              if (m && m.source && m.source.kind === 'model') {
                const t = textOf(m.content)
                if (t) { pend.answer = t; pend.time = ev.time }
              }
            } else if (pend && ev.type === 'turn/end' && ev.data && ev.data.turn === pend.turn) {
              pend = null
            }
          }
          if (pend) pendingTurns.set(header.id, pend)
        }
      } catch (e) {
        debugLog('prime sessions failed: ' + (e && e.message))
      }
    }

    function addSurfaced(sessionId, kind, texts) {
      if (!sessionId || !texts || texts.length === 0) return
      let entry = surfaced.get(sessionId)
      if (!entry) { entry = { memory: [], web: [] }; surfaced.set(sessionId, entry) }
      const list = kind === 'web' ? entry.web : entry.memory
      const cap = kind === 'web' ? 8 : 16
      const maxLen = kind === 'web' ? 8000 : 3000
      const now = Date.now()
      for (const t of texts) {
        if (typeof t !== 'string' || !t) continue
        list.push({ t: t.slice(0, maxLen), at: now })
      }
      const keep = list.filter((f) => now - f.at < 7200000)
      while (keep.length > cap) keep.shift()
      if (kind === 'web') entry.web = keep
      else entry.memory = keep
    }
    function stripFragments(text, frags) {
      if (!text || !frags || frags.length === 0) return text
      const sorted = frags
        .filter((f) => typeof f === 'string' && f.length >= STRIP_MIN)
        .sort((a, b) => b.length - a.length)
      if (sorted.length === 0) return text
      let out = text
      for (const f of sorted) {
        if (out.includes(f)) out = out.split(f).join('')
      }
      out = out.replace(/\n{3,}/g, '\n\n').trim()
      if (out.length < Math.max(1, text.length * 0.15)) return text
      return out
    }
    function recordPair(wpath, sessionId, turn, question, answer, time, sessionTitle) {
      const state = ensureState(wpath)
      if (!state.db) return false
      const key = sessionId + ':' + turn
      if (state.db.keys.has(key)) return false
      const frags = surfaced.get(sessionId)
      const strips = []
      if (frags) {
        for (const f of frags.memory) strips.push(f.t)
        for (const f of frags.web) strips.push(f.t)
      }
      const clean = stripFragments(answer, strips)
      if (!clean) return false
      const entry = {
        id: 'm' + (++msgCounter) + '-' + Date.now().toString(36),
        question: redactSecrets(String(question)).slice(0, 8000),
        answer: redactSecrets(clean).slice(0, 20000),
        time,
        sessionId,
        turn,
      }
      if (typeof sessionTitle === 'string' && sessionTitle) entry.sessionTitle = sessionTitle
      state.db.entries.push(entry)
      state.db.keys.add(key)
      trimDb(state)
      queueSave(wpath)
      return true
    }

    function tokenize(q) {
      const s = String(q).toLowerCase().trim()
      if (!s) return []
      const tokens = []
      for (const m of s.matchAll(/[a-z0-9]+/g)) if (m[0].length >= 2) tokens.push(m[0])
      for (const m of s.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g)) {
        const run = m[0]
        if (run.length >= 2) for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
      }
      if (tokens.length === 0) tokens.push(s)
      return [...new Set(tokens)]
    }
    function searchEntriesLegacy(entries, query) {
      const tokens = tokenize(query)
      if (tokens.length === 0) return []
      const scored = []
      for (const en of entries) {
        const ql = String(en.question || '').toLowerCase()
        const al = String(en.answer || '').toLowerCase()
        let score = 0
        for (const t of tokens) {
          if (ql.includes(t)) score += t.length * 3
          else if (al.includes(t)) score += t.length
        }
        if (score > 0) scored.push({ en, score })
      }
      scored.sort((a, b) => b.score - a.score || (b.en.time || 0) - (a.en.time || 0))
      return scored
    }
    function searchEntries(entries, query, limit, state, wpath) {
      const scored = searchEntriesScored(entries, query, state, wpath)
      return scored.slice(0, limit > 0 ? limit : scored.length).map((s) => s.en)
    }

    // ---- SQLite FTS5 BM25 检索层（v0.3.0）----
    // 派生索引：memory.json 仍是唯一权威数据，index.sqlite 只服务检索，
    // 可随时删除重建；任何环节失败自动回退旧的关键词打分算法。
    let sqliteNS = null
    const ftsNodeVer = (typeof process !== 'undefined' && process.versions && process.versions.node) || '?'
    import('node:sqlite').then((m) => { sqliteNS = m; debugLog('fts: node:sqlite available (node ' + ftsNodeVer + ')') }).catch((e) => {
      debugLog('fts: node:sqlite import FAILED (node ' + ftsNodeVer + '): ' + (e && e.message))
    })
    const FTS_HALF_LIFE_DAYS = 30   // 时间衰减半衰期：30 天前的记忆相关性折半（评测后从 14 放宽）
    const FTS_KEEP_RATIO = 0.15     // 相对阈值：得分低于最高分 15% 的条目不注入
    const FTS_ANSWER_CAP = 4000     // 索引时答案只取前 4000 字符，抑制"超长答案词汇垄断"

    // 与 tokenize 同规则，但保留重复项（BM25 需要词频）且单字也保留
    function tokenizeRaw(q) {
      const s = String(q).toLowerCase().trim()
      if (!s) return []
      const tokens = []
      for (const m of s.matchAll(/[a-z0-9]+/g)) if (m[0].length >= 2) tokens.push(m[0])
      for (const m of s.matchAll(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g)) {
        const run = m[0]
        if (run.length >= 2) for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
        else tokens.push(run)
      }
      if (tokens.length === 0 && s) tokens.push(s)
      return tokens
    }
    function ftsQuote(tok) { return '"' + String(tok).replace(/"/g, '""') + '"' }

    function ftsStateOf(state) {
      if (!state.fts) state.fts = { db: null, stamp: '', failed: false }
      return state.fts
    }
    // 打开（或校验/重建）索引；返回可用的 DatabaseSync 或 null（回退）
    function ftsEnsure(wpath, state) {
      const f = ftsStateOf(state)
      if (!sqliteNS) { debugLog('fts: skipped (module not loaded yet)'); return null }
      if (!state.db) { debugLog('fts: skipped (db not loaded)'); return null }
      if (f.failed) return null
      const db = state.db
      const stamp = db.entries.length + '|' + (db.entries.length ? db.entries[db.entries.length - 1].id : '') + '|' + (state.rev || 0)
      if (f.db && f.stamp === stamp) return f.db
      try {
        if (!f.db) {
          // wpath 是真实文件系统路径,直接拼接;不依赖 fs.resolve 的返回格式
          const p = joinPath(wpath, '.dsh/memory-db/index.sqlite')
          const pdb = new sqliteNS.DatabaseSync(p)
          pdb.exec("PRAGMA journal_mode=WAL; CREATE VIRTUAL TABLE IF NOT EXISTS mem USING fts5(q, a, s, eid UNINDEXED, tokenize='unicode61');")
          f.db = pdb
        }
        const t0 = Date.now()
        f.db.exec('BEGIN; DELETE FROM mem;')
        const ins = f.db.prepare('INSERT INTO mem(q, a, s, eid) VALUES (?, ?, ?, ?)')
        for (const en of db.entries) {
          ins.run(
            tokenizeRaw(en.question).join(' '),
            tokenizeRaw(String(en.answer || '').slice(0, FTS_ANSWER_CAP)).join(' '),
            tokenizeRaw(en.sessionTitle || '').join(' '),
            en.id,
          )
        }
        f.db.exec('COMMIT;')
        f.stamp = stamp
        if (db.entries.length > 0) debugLog('fts: index rebuilt (' + db.entries.length + ' entries, ' + (Date.now() - t0) + 'ms)')
        return f.db
      } catch (e) {
        f.failed = true
        try { if (f.db) f.db.close() } catch { /* ignore */ }
        f.db = null
        debugLog('fts unavailable, legacy fallback: ' + (e && e.message))
        return null
      }
    }
    // BM25(问题×6, 回答×1, 会话标题×2) × 时间衰减，再按相对阈值过滤弱相关
    // 调参依据（离线 A/B 评测 8 用例）：问题侧命中才是"当时真正讨论的事"，
    // 权重须显著压过词汇量大的长答案；时间衰减放宽到 30 天防新条目垄断
    function ftsSearch(wpath, state, expr, limit) {
      const pdb = ftsEnsure(wpath, state)
      if (!pdb) return null
      try {
        const rows = pdb.prepare('SELECT eid, bm25(mem, 6.0, 1.0, 2.0) AS r FROM mem WHERE mem MATCH ? ORDER BY r LIMIT ?').all(expr, limit)
        const byId = new Map(state.db.entries.map((en) => [en.id, en]))
        const now = Date.now()
        const out = []
        for (const row of rows) {
          const en = byId.get(String(row.eid))
          if (!en) continue
          const ageDays = Math.max(0, (now - (en.time || now)) / 86400000)
          const decay = Math.pow(0.5, ageDays / FTS_HALF_LIFE_DAYS)
          const raw = -Number(row.r)
          if (raw <= 0) continue
          out.push({ en, score: raw * decay, raw })
        }
        if (out.length === 0) return []
        out.sort((a, b) => b.score - a.score || (b.en.time || 0) - (a.en.time || 0))
        const cut = Math.max(out[0].score * FTS_KEEP_RATIO, 1e-9)
        return out.filter((o) => o.score >= cut)
      } catch (e) {
        debugLog('fts search failed, legacy fallback: ' + (e && e.message))
        return null
      }
    }

    function searchEntriesScored(entries, query, state, wpath) {
      const tokens = tokenize(query)
      if (tokens.length === 0) return []
      if (state && wpath) {
        const hits = ftsSearch(wpath, state, tokens.map(ftsQuote).join(' OR '), 200)
        if (hits) return hits
      }
      return searchEntriesLegacy(entries, query)
    }

    // ---- pkg-29 关键词直接匹配检索 + 记忆资料构造 ----
    function searchByKeywords(entries, keywords, state, wpath) {
      const kws = (keywords || []).filter((k) => typeof k === "string" && k.trim()).map((k) => k.trim().toLowerCase())
      if (kws.length === 0) return []
      if (state && wpath) {
        // 每个关键词按原始词序做短语匹配（中文经二元组化后短语可精确还原），OR 并集
        const expr = kws.map((k) => tokenizeRaw(k).map(ftsQuote).join(' ')).filter((p) => p).map((p) => '(' + p + ')').join(' OR ')
        if (expr) {
          const hits = ftsSearch(wpath, state, expr, 200)
          if (hits) {
            // BM25×衰减 已含相关度排序；关键词路径沿用时间新→旧的习惯排序语义
            hits.sort((a, b) => b.score - a.score || (b.en.time || 0) - (a.en.time || 0))
            return hits.map((h) => h.en)
          }
        }
      }
      const hits = []
      for (const en of entries) {
        const ql = String(en.question || "").toLowerCase()
        const al = String(en.answer || "").toLowerCase()
        let score = 0
        for (const k of kws) {
          if (ql.includes(k)) score += k.length * 3
          else if (al.includes(k)) score += k.length
        }
        if (score > 0) hits.push({ en, score })
      }
      hits.sort((a, b) => (b.en.time || 0) - (a.en.time || 0))
      return hits.map((h) => h.en)
    }
    function renderMemoryEntry(db, h) {
      const lines = []
      lines.push("")
      lines.push('时间: ' + iso(h.time))
      if (h.sessionTitle) {
        const evo = titleEvolutionText(db, h.sessionId)
        lines.push('会话: ' + h.sessionTitle + (evo ? '（' + evo + '）' : ''))
      }
      lines.push('问: ' + String(h.question).slice(0, 800))
      lines.push('答: ' + String(h.answer).slice(0, 1500))
      return lines.join('\n')
    }
    function memoryHead(keywords, purpose) {
      const head = purpose === undefined
        ? '【历史记忆参考 · 项目记忆库】'
        : '【工况判定】当前工况: ' + (purpose === 'chat' ? '闲聊陪伴' : '执行任务') + '\n【历史记忆参考 · 项目记忆库】'
      return head + '以下是根据你提炼的关键词「' + keywords.join('、') + '」从项目记忆库中检索到的相关记忆资料，请结合这些记忆作答：'
    }
    function memoryTail() {
      return '\n\n请以以上记忆资料为参考判断用户意图，再回答用户当前的问题；若记忆与当前问题无关则忽略。'
    }
    // ── dsh 版本兼容:session.events 在 dsh >= 0.2 被移除,改用 snapshotEvents() ──
    // 返回统一快照数组;调用方按"每 step 取一次"使用,不要在循环里反复取。
    function sessionEvents(session) {
      if (!session) return []
      try {
        if (typeof session.snapshotEvents === 'function') {
          const arr = session.snapshotEvents()
          return Array.isArray(arr) ? arr : []
        }
      } catch (e) { /* fall through to legacy */ }
      const ev = session.events
      if (!ev) return []
      if (Array.isArray(ev)) return ev
      try {
        if (typeof ev.entries === 'function') {
          const out = []
          for (const [, v] of ev.entries()) out.push(v)
          return out
        }
        if (typeof ev.values === 'function') return Array.from(ev.values())
      } catch (e) { /* ignore */ }
      return []
    }
    function lastInjectedText(agent) {
      try {
        const events = sessionEvents(agent && agent.session)
        if (events.length === 0) return null
        let last = null
        for (const ev of events) {
          if (ev && ev.type === 'user/message') {
            const m = ev.data
            if (m && m.source && m.source.kind === PLUGIN_KIND) {
              const t = textOf(m.content)
              if (t) last = t
            }
          }
        }
        return last
      } catch (e) { return null }
    }
    async function summarizeChunk(text, agent, signal) {
      const prompt = '把下面的历史问答记忆压缩成简明摘要，保留关键信息（时间、主题、结论、约定、数据）。只输出摘要正文，不要任何前言：\n\n' + text
      return await askClassifierA(agent, prompt, signal, 1024)
    }
    function splitText(text, maxLen) {
      const parts = []
      let cur = ""
      for (const line of String(text).split("\n")) {
        if (cur.length + line.length + 1 > maxLen && cur) { parts.push(cur); cur = line }
        else cur = cur ? cur + "\n" + line : line
      }
      if (cur) parts.push(cur)
      return parts
    }
    async function summarizeRemaining(rest, db, budgets, agent, signal) {
      const target = Math.min(Math.round(budgets.window * SUMMARY_RATIO), Math.max(0, budgets.injectCap - Math.round(budgets.window * ORIGINAL_RATIO)))
      if (target <= 0) return null
      let chunks = []
      let cur = ""
      for (const h of rest) {
        const block = renderMemoryEntry(db, h)
        if (cur.length + block.length > 8000 && cur) { chunks.push(cur); cur = block }
        else cur += block
      }
      if (cur) chunks.push(cur)
      if (chunks.length === 0) return null
      let merged = ""
      for (const c of chunks) {
        const s = await summarizeChunk(c, agent, signal)
        if (!s) return null
        merged += (merged ? "\n" : "") + s
      }
      let guard = 0
      while (estimateTokens(merged) > target && guard < 3) {
        const parts = splitText(merged, 8000)
        if (parts.length <= 1) break
        let next = ""
        let ok = true
        for (const p of parts) {
          const s = await summarizeChunk(p, agent, signal)
          if (!s) { ok = false; break }
          next += (next ? "\n" : "") + s
        }
        if (!ok || !next) break
        merged = next
        guard++
      }
      return merged
    }
    async function buildStandardText(db, hits, budgets, keywords, agent, signal, purpose) {
      const head = memoryHead(keywords, purpose)
      const tail = memoryTail()
      const originalCap = Math.min(Math.round(budgets.window * ORIGINAL_RATIO), budgets.injectCap)
      let used = estimateTokens(head) + estimateTokens(tail)
      const originals = []
      for (const h of hits) {
        const block = renderMemoryEntry(db, h)
        const t = estimateTokens(block)
        if (used + t > originalCap) break
        originals.push(block)
        used += t
      }
      let text = head + originals.join("") + tail
      let summary = null
      if (originals.length < hits.length) {
        const rest = hits.slice(originals.length)
        summary = await summarizeRemaining(rest, db, budgets, agent, signal)
        if (summary) text = head + originals.join("") + "\n\n【较早的相关记忆摘要】\n" + summary + tail
      }
      // 一条记忆都放不下时宁可不注入:只发标题+尾注的空块纯属污染上下文
      if (originals.length === 0 && !summary) return null
      return text
    }
    function buildLightText(db, hits, budgets, keywords, purpose) {
      const cap = Math.min(Math.round(budgets.window * 0.05), budgets.available)
      const head = memoryHead(keywords, purpose)
      const tail = memoryTail()
      let used = estimateTokens(head) + estimateTokens(tail)
      let body = ""
      for (const h of hits) {
        const block = renderMemoryEntry(db, h)
        const t = estimateTokens(block)
        if (used + t > cap) break
        body += block
        used += t
      }
      if (!body) return null
      return head + body + tail
    }
    // ---- v0.6.8 关键词质量门槛 ----
    // 分类器有时会把句子切成单字滑动二元组(如「我现」「在刚」)——这类碎片在
    // FTS 里是子串匹配,几乎什么都能命中,是"注入大量无关内容"的主要来源。
    // 规则:每个关键词必须是"有意义的词或短语":
    //   - 长度 >= 2 的 CJK 连续段、或 >= 2 的字母数字段;
    //   - 且不是另一个更长关键词的子串(重复信息);
    //   - 拒绝"我现/在刚/查一/一下"这类跨词边界的二元组碎片:一个二元组要保留,
    //     必须作为整体出现在某个更长关键词里(说明分类器真的想搜这个词),
    //     或者本身是英文/数字词。
    function meaningfulKeywords(keywords) {
      const raw = (keywords || []).filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim())
      if (raw.length === 0) return []
      // v0.6.11: 滑动二元组链识别——相邻的两个二字中文关键词若首尾重叠一个字
      // (我看→看到→到新→新版→版本…),就是暴力切句产生的碎片,整链丢弃。
      // 这是 v0.6.8 注释里描述过、但当时没有实现的"相邻碎片拼接"判定。
      const chainFrag = new Set()
      for (let i = 0; i + 1 < raw.length; i++) {
        const a = raw[i], b = raw[i + 1]
        if (/^[\u4e00-\u9fff]{2}$/.test(a) && /^[\u4e00-\u9fff]{2}$/.test(b) && a.slice(1) === b.slice(0, 1)) {
          chainFrag.add(i)
          chainFrag.add(i + 1)
        }
      }
      const out = []
      for (let i = 0; i < raw.length; i++) {
        if (chainFrag.has(i)) continue
        const k = raw[i]
        const kl = k.toLowerCase()
        if (kl.length < 2) continue
        const isAscii = /^[a-z0-9][a-z0-9 _\.\-]*$/i.test(kl)
        if (!isAscii) {
          // 中文碎片识别:长度 <=2 的纯 CJK,且它同时出现在"原始关键词串的相邻拼接"里
          // (说明是分类器从句子里滑出来的二元组,而不是想搜的词)
          // 例:「我现」「在刚」「查一」——它们拼起来正好是"我现在""调查一",是句子碎片
          if (/^[\u4e00-\u9fff]{1,2}$/.test(kl)) {
            // 高频虚词开头(或整词即虚词)→ 句子碎片
            const FRAG_HEADS = '我就我的我们你还你再你们他她它们那个这个什么怎么为什么不要没有自己现在然后所以但是因为如果虽然觉得知道以及还是对于通过关于可以应该'
            if (FRAG_HEADS.includes(kl[0]) || FRAG_HEADS.includes(kl)) continue
          }
        }
        // 去重(忽略大小写)
        if (out.some((o) => o.toLowerCase() === kl)) continue
        out.push(k)
      }
      return out
    }
    async function buildInjection(agent, wpath, verdict, query, signal, budgetsOverride) {
      const state = ensureState(wpath)
      await loadDb(wpath)
      // v0.6.11: 判定没带关键词时,兜底改用"短语式提取"(英文词/数字、引号短语、≥3字中文段),
      // 不再用 tokenize() 的滑动二元组——二元组碎片会污染检索(命中海量无关记忆)并在面板显示为乱码。
      const rawKeywords = verdict.keywords && verdict.keywords.length > 0 ? verdict.keywords : extractQueryEntities(query)
      const keywords = meaningfulKeywords(rawKeywords)
      const droppedKw = rawKeywords.length - keywords.length
      if (droppedKw > 0) debugLog('kw filter: dropped ' + droppedKw + ' fragment keyword(s) of ' + rawKeywords.length)
      // 全部关键词都被过滤掉时,回退到用户问题的实体词(而不是碎片二元组)
      const effectiveKeywords = keywords.length > 0 ? keywords : extractQueryEntities(query)
      if (effectiveKeywords.length === 0) return null
      const allHits = searchByKeywords(state.db.entries, effectiveKeywords, state, wpath)
      // 同会话过滤:本会话自己的历史已在上下文里,再注入一遍纯属浪费
      const curSid = agent && agent.session && agent.session.header ? agent.session.header.id : undefined
      const hits = curSid ? allHits.filter((h) => h.sessionId !== curSid) : allHits
      const sameSessionSkipped = allHits.length - hits.length
      if (sameSessionSkipped > 0) {
        const c0 = stats.get(wpath) || {}
        bumpStats(wpath, { sameSessionSkipped: (c0.sameSessionSkipped || 0) + sameSessionSkipped })
        debugLog('inject filter: skipped ' + sameSessionSkipped + ' same-session entries')
      }
      if (hits.length === 0) return null
      addSurfaced(agent.session.header.id, "memory", hits.map((h) => h.question + "\n" + h.answer))
      const mode = verdict.task === 'single' ? 'single' : 'normal'
      const budgets = budgetsOverride || await computeBudgets(agent, mode)
      if (!budgets || budgets.injectCap <= 0) return null
      // ---- v0.6.8 相关性精筛(rerank) ----
      // FTS 命中 ≠ 相关:OR 查询会把只碰过一个词的条目也捞进来。
      // 注入前用一次轻量模型调用,对 top 候选做相关性 0~5 打分,只注入 >=3 分的。
      const reranked = await rerankHits(agent, query, hits, signal)
      if (reranked && reranked.length === 0) {
        bumpStats(wpath, { rerankDropped: ((stats.get(wpath) || {}).rerankDropped || 0) + 1 })
        debugLog('rerank: 0 relevant entries, skip injection')
        return null
      }
      const finalHits = reranked || hits
      if (reranked) {
        const rs = stats.get(wpath) || {}
        bumpStats(wpath, { rerankKept: (rs.rerankKept || 0) + finalHits.length, rerankSeen: (rs.rerankSeen || 0) + Math.min(hits.length, 12) })
        debugLog('rerank: kept ' + finalHits.length + ' of ' + hits.length + ' hits')
      }
      let text = null
      if (mode === 'single') {
        text = buildLightText(state.db, finalHits, budgets, effectiveKeywords, verdict.purpose)
      } else {
        text = await buildStandardText(state.db, finalHits, budgets, effectiveKeywords, agent, signal, verdict.purpose)
      }
      if (!text) return null
      return { text: redactSecrets(text), mode, budgets, count: finalHits.length }
    }

    // 从用户问题里提取"实体性"关键词(英文词/数字/专名短语),避免碎片二元组
    function extractQueryEntities(query) {
      const s = String(query || '')
      const out = []
      for (const m of s.matchAll(/[A-Za-z][A-Za-z0-9_-]{1,}/g)) out.push(m[0])
      for (const m of s.matchAll(/[0-9][0-9\.\-]{1,}/g)) out.push(m[0])
      // 中文:取引号/书名号内的短语(含中文弯引号 “”)
      for (const m of s.matchAll(/[「“『"]([^」"』”]{2,12})[」"』”]/g)) out.push(m[1])
      // v0.6.11:中文连续段先按高频虚词(的/了/是/我/们/在/有/一/个/什么…)切分,
      // 再取剩余 ≥3 字的段(长段按 8 字截断)——从源头避免产生二字二元组碎片。
      const SPLIT = /[的了是我你他她它们就都也很在一有什么个吗呢吧啊呀哦这那着]/
      for (const run of s.matchAll(/[\u4e00-\u9fff]+/g)) {
        for (const seg of run[0].split(SPLIT)) {
          if (seg.length < 3) continue
          for (let i = 0; i < seg.length; i += 8) {
            const piece = seg.slice(i, i + 8)
            if (piece.length >= 3) out.push(piece)
          }
        }
      }
      return [...new Set(out)].slice(0, 8)
    }

    // 相关性精筛:把候选条目的问题行+首行答案交给分类器同款通道打分。
    // 返回排序后的相关条目;通道不可用/超时返回 null(退回原排序,不阻塞注入)。
    async function rerankHits(agent, query, hits, signal) {
      if (llm === undefined || hits.length === 0) return null
      if (hits.length === 1) return hits  // 单条命中无需筛
      const RERANK_MAX = 12   // 最多送 12 条去筛,控制成本
      const candidates = hits.slice(0, RERANK_MAX)
      const lines = candidates.map((h, i) => {
        const q = String(h.question || '').replace(/\s+/g, ' ').slice(0, 120)
        const a = String(h.answer || '').replace(/\s+/g, ' ').slice(0, 100)
        return (i + 1) + '. ' + q + ' → ' + a
      })
      const prompt = '用户问题: ' + String(query || '').slice(0, 400) +
        '\n\n候选历史记忆:\n' + lines.join('\n') +
        '\n\n判断每条记忆对回答用户问题的价值,输出仅 JSON(不要其他文字):{"keep":[编号,编号,...],"reason":"一句话"}' +
        '\n标准:记忆内容必须与问题主题直接相关(同一任务/同一对象/直接回答所需信息);仅词汇偶然重叠、主题不同的丢弃。宁缺毋滥。'
      // v0.6.12:精筛模型输入同样先脱敏(历史条目可能早于脱敏规则扩展而入库)
      const out = await askClassifierA(agent, redactSecrets(prompt), signal, 600)
      if (!out) { debugLog('rerank: model call failed, keep original order'); return null }
      try {
        const m = out.match(/\{[\s\S]*\}/)
        if (!m) { debugLog('rerank: unparsable, keep original order'); return null }
        const obj = JSON.parse(m[0])
        if (!Array.isArray(obj.keep)) { debugLog('rerank: no keep array, keep original order'); return null }
        const keepIdx = new Set(obj.keep.map((n) => Math.trunc(Number(n)).valueOf()).filter((n) => Number.isInteger(n) && n >= 1 && n <= candidates.length))
        const kept = candidates.filter((_, i) => keepIdx.has(i + 1))
        return kept
      } catch (e) {
        debugLog('rerank: parse failed: ' + (e && e.message))
        return null
      }
    }


    // ---- pkg-30 动态历史压缩(注入前腾空间) ----
    // 规则:真实可用余量 < 期望注入量(窗口20%)时,先压缩一次历史,再按压缩后的
    // 假设空间重算预算并注入。压缩后拿不到新 usage,按"内容预算"假设历史已收缩。
    async function ensureRoom(agent, wpath, budgets, signal) {
      try {
        if (compaction === undefined) return budgets
        const need = Math.round(budgets.window * BUDGET_RATIO)
        if (budgets.available >= need) return budgets
        const prev = compactState.get(wpath)
        if (prev && Date.now() - prev < COMPACT_MIN_INTERVAL_MS) {
          debugLog('compact skipped (recent) available=' + budgets.available + ' need=' + need)
          return budgets
        }
        await compaction.compactNow(agent, signal)
        compactState.set(wpath, Date.now())
        const c4 = stats.get(wpath) || {}
        bumpStats(wpath, { compactions: (c4.compactions || 0) + 1, lastCompactAt: Date.now() })
        const used2 = Math.min(budgets.used, budgets.contentCap)
        const available2 = Math.max(0, budgets.window - used2 - budgets.maxTokens - budgets.safety)
        const contentCap2 = Math.min(Math.round(budgets.window * CONTENT_RATIO), available2)
        const injectCap2 = Math.min(Math.round(budgets.window * BUDGET_RATIO), available2)
        debugLog('compactNow to make room: available=' + budgets.available + ' -> ' + available2 + ' (need=' + need + ')')
        return Object.assign({}, budgets, {
          used: used2,
          usedSource: budgets.usedSource + '+compact',
          available: available2,
          contentCap: contentCap2,
          injectCap: injectCap2,
          historyCap: Math.max(0, contentCap2 - injectCap2),
        })
      } catch (e) {
        debugLog('compactNow(to make room) failed(下回合重试): ' + (e && e.message))
        return budgets
      }
    }

    // ---- pkg-27 上下文优化: 估算器 / 窗口解析 / 动态预算 ----
    function estimateTokens(text) {
      if (!text) return 0
      let cjk = 0
      let other = 0
      for (const ch of String(text)) {
        const code = ch.codePointAt(0)
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) cjk++
        else other++
      }
      return Math.ceil(cjk + other / 4)
    }
    function estimateMessageTokens(message) {
      let total = 0
      const blocks = message && message.content
      if (Array.isArray(blocks)) {
        for (const b of blocks) {
          // reasoning 块不会回传给模型,计入"已用"会把预算估高
          if (!b || b.type === 'reasoning') continue
          if (typeof b.text === 'string' && b.text) total += estimateTokens(b.text)
        }
      }
      return total
    }
    // 上下文窗口解析。
    // 注意:agent.options 里的 provider/model 可能是**默认模型**,而会话通过
    // model/selection 把实际请求路由到了另一个模型(model-selection 在
    // agent/request 瀑布里覆盖路由)。只信 options 会把窗口算错:例如默认模型
    // 1M、实际本地模型 256K 时,按 1M 的 15%/5% 注入就会一次塞进几十万 token,
    // 直接把会话撑爆。这里同时收集三路候选并取**最小值**(宁小勿大):
    //   1) 会话日志里最近一条 request/context 的 contextWindow(= 上次请求实际用的窗口)
    //   2) 最近一条 model/selection 选中模型的 contextWindow
    //   3) agent.options 路由的 contextWindow(兜底)
    async function resolveContextWindow(agent) {
      const candidates = []
      try {
        const events = sessionEvents(agent && agent.session)
        let lastCtx = null
        let lastSel = null
        for (let i = events.length - 1; i >= 0 && (!lastCtx || !lastSel); i--) {
          const ev = events[i]
          if (!ev || typeof ev !== 'object') continue
          const d = ev.data || {}
          if (!lastCtx && ev.type === 'request/context') {
            const w = d.contextWindow
            if (Number.isInteger(w) && w > 0) {
              lastCtx = { window: w }
              candidates.push({ window: w, source: 'session:request/context' })
            }
          }
          if (!lastSel && ev.type === 'model/selection' && typeof d.provider === 'string' && typeof d.model === 'string') {
            lastSel = { provider: d.provider, model: d.model }
          }
        }
        if (lastSel && llm !== undefined) {
          try {
            const info = await llm.resolveModelInfo(lastSel.provider, lastSel.model)
            const w = info && info.context && info.context.contextWindow
            if (Number.isInteger(w) && w > 0) candidates.push({ window: w, source: 'session:model/selection=' + lastSel.provider + '/' + lastSel.model })
          } catch (e) {
            debugLog('resolve window(model/selection) failed: ' + (e && e.message))
          }
        }
      } catch (e) {
        debugLog('resolve window(session) failed: ' + (e && e.message))
      }
      try {
        const options = agent && agent.options
        const provider = options && typeof options.provider === 'string' ? options.provider : undefined
        const model = options && typeof options.model === 'string' ? options.model : undefined
        if (llm !== undefined && provider && model) {
          const info = await llm.resolveModelInfo(provider, model)
          const w = info && info.context && info.context.contextWindow
          if (Number.isInteger(w) && w > 0) candidates.push({ window: w, source: 'model:' + provider + '/' + model })
        }
      } catch (e) {
        debugLog('resolveContextWindow failed: ' + (e && e.message))
      }
      if (candidates.length > 0) {
        let best = candidates[0]
        for (const c of candidates) if (c.window < best.window) best = c
        return { window: best.window, source: best.source + (candidates.length > 1 ? '|min' : '') }
      }
      return { window: DEFAULT_CONTEXT_WINDOW, source: 'default:' + DEFAULT_CONTEXT_WINDOW }
    }
    // 真实用量:最近一条 assistant/message 的 usage(prompt = input + cacheRead + cacheWrite)
    function lastUsageTokens(agent) {
      try {
        const events = sessionEvents(agent && agent.session)
        if (!events || events.length === 0) return null
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i]
          if (!ev || typeof ev !== 'object' || ev.type !== 'assistant/message') continue
          const u = ev.data && ev.data.usage
          if (!u || typeof u !== 'object') continue
          const input = typeof u.inputTokens === 'number' ? u.inputTokens : 0
          const cacheRead = typeof u.cacheReadTokens === 'number' ? u.cacheReadTokens : 0
          const cacheWrite = typeof u.cacheWriteTokens === 'number' ? u.cacheWriteTokens : 0
          const prompt = input + cacheRead + cacheWrite
          if (prompt > 0) return { prompt, index: i }
        }
      } catch (e) {
        debugLog('lastUsageTokens failed: ' + (e && e.message))
      }
      return null
    }
    // 已用上下文:优先用系统真实 usage(上一次请求的 prompt + 之后新增消息),
    // 适配器没返回 usage 时退回事件日志估算(跳过 reasoning 块)
    function measureUsedTokens(agent) {
      const u = lastUsageTokens(agent)
      if (u) {
        let used = u.prompt
        try {
          const events = sessionEvents(agent && agent.session)
          // usage 是"发出那条 assistant 消息之前"的 prompt,该消息正文 + 之后的消息要补上
          for (let i = u.index; i < events.length; i++) {
            const ev = events[i]
            if (!ev || typeof ev !== 'object') continue
            if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue
            const d = ev.data || {}
            used += estimateMessageTokens(d.message || d)
          }
        } catch (e) {
          debugLog('measureUsedTokens delta failed: ' + (e && e.message))
        }
        return { used, source: 'usage' }
      }
      let used = SYSTEM_PROMPT_EST
      try {
        const events = sessionEvents(agent && agent.session)
        if (events.length > 0) {
          for (const ev of events) {
            if (!ev || typeof ev !== 'object') continue
            if (ev.type === 'user/message' || ev.type === 'assistant/message') {
              const data = ev.data
              const msg = data && data.message ? data.message : data
              used += estimateMessageTokens(msg)
            }
          }
        }
      } catch (e) {
        debugLog('estimateUsedTokens failed: ' + (e && e.message))
      }
      return { used, source: 'log' }
    }
    function estimateUsedTokens(agent) {
      return measureUsedTokens(agent).used
    }
    async function computeBudgets(agent, mode) {
      const resolved = await resolveContextWindow(agent)
      const window = resolved.window
      const measured = measureUsedTokens(agent)
      const used = measured.used
      const options = agent && agent.options
      const maxTokens = options && typeof options.maxTokens === 'number' ? options.maxTokens : DEFAULT_MAX_TOKENS
      const safety = Math.round(window * SAFETY_MARGIN)
      const available = Math.max(0, window - used - maxTokens - safety)
      const contentCap = Math.min(Math.round(window * CONTENT_RATIO), available)
      const ratio = mode === 'single' ? SINGLE_RATIO : BUDGET_RATIO
      const injectCap = Math.min(Math.round(window * ratio), available)
      return {
        window,
        windowSource: resolved.source,
        used,
        usedSource: measured.source,
        maxTokens,
        safety,
        available,
        contentCap,
        injectCap,
        historyCap: Math.max(0, contentCap - injectCap),
      }
    }
    function bumpStats(wpath, patch) {
      const cur = stats.get(wpath) || { injections: 0, dedupeHits: 0, intents: {}, lastDecision: null, lastMode: null }
      stats.set(wpath, Object.assign(cur, patch))
    }

    // ---- pkg-28 分类器: 三态判定(recall/continue/shift) + 关键词提炼 ----
    // 分类器人格声明:防止它被当作通用助手/子代理使唤(仅当 provider 支持 persona 时下发)
    const CLASSIFIER_PERSONA = '你是记忆库的内部话题分类器，唯一职责是对收到的判定输入输出一行判定 JSON。' +
      '你不是通用助手：不回答任何问题、不执行任何任务、不调用任何工具。' +
      '若收到的内容不含「当前问题:」标记（例如被转交的任务或闲聊），只回复 {"intent":"continue","task":"normal","keywords":[]}。'
    function classifierSystemPrompt() {
      return '你是「话题延续性分类器」。根据最近对话与当前问题判断用户意图，只输出 JSON。\n' +
      '判断规则（按优先级，短路）：\n' +
      '1. 回忆需求 recall：用户需要的信息**不在上面给出的最近对话里**（更早的对话、跨会话的历史决定/数据/人名），必须从记忆库找回。判定时先自问：回答当前问题所需的关键信息，是否已经在最近对话中出现过？出现过的属于 continue；只有确实缺失才是 recall。显式说法（"我们之前…""上次你说过…""你记不记得…"，仅示例）只是线索，仍以上述"信息是否已在上下文中"为准。确实判断不了信息是否存在时，倾向 recall（宁多勿漏）。\n' +
      '2. 延续 continue：当前问题在推进上一轮话题（同主题追问/补充/修正）。判定时先对照上一轮的助手回复：当前消息是否在回应它提出的问题、选项、方案，或补充它索要的信息？是则视为推进同一话题，而不是新话题——哪怕这条消息本身很短、与上文没有词汇重叠（例如只给出一串代码/链接/路径/凭据，或只回一句"行""选第二个"）。\n' +
      '3. 转向 shift：新话题。此时再判任务类型：single=单次任务（如"今天天气如何？"）；normal=常规话题。\n' +
      'purpose：判断用户当前这句话的主要目的。chat=闲聊陪伴/情绪交流/思想实验与架空世界推演（不需要完成任何现实任务）；task=需要获取信息、执行操作、创作产出、做决策等实际工作。判定的核心是"用户要的是陪伴共鸣还是做事"；要求修改代码、界面、配置、文档或排查问题的请求一律属于 task，即使语气轻松；拿不准时倾向 task。\n' +
      '输出仅 JSON（不要任何其他文字）：{"intent":"recall|continue|shift","task":"single|normal","purpose":"chat|task","keywords":["..."]}\n' +
      'keywords：intent=recall 或 shift 时从当前问题提炼 3~10 个检索关键词（中英文均可）；intent=continue 时为空数组。\n' +
      'keywords 提炼纪律：必须描述"用户当前问题要找的内容"，从当前问题出发——recall 时想清楚"用户想回忆起的到底是什么事"，shift 时抓住新话题的核心概念；不得把最近对话里的高频热词直接当关键词（那是话题，不是检索目标）。若当前问题指涉刚才的交互或系统行为（如"刚才那次检索/你上一轮的回答"），keywords 应描述被指涉的事物本身（如"检索 结果/评估"）。\n' +
      'keywords 形态纪律（检索器只会做整词/短语匹配）：每个关键词必须是完整的词或短语——名词、专名、数字、术语、3 字以上的中文短语，如「现金流量表」「390地块」「BM25调参」。\n' +
      '**禁止**输出从句子里滑切出来的两字碎片（如「我现」「在刚」「查一」「一下」——"我现在刚""调查一下"被切碎的残片）和高频虚词（如「帮我」「看看」「这个」「现在」）：这类碎片会导致检索命中海量无关记忆，已被下游过滤器直接丢弃，碎片占比过高时本次检索等于作废。\n' +
      '会话首问（无历史）时不存在 continue，只输出 recall 或 shift。\n' +
      '合并判定：若输入含「尚未得到回复的用户提问」块，说明上一条（或多条）提问没有获得回答（被打断、模型未输出或用户撤回）。此时当前问题通常是对它的补充、追问或替代——必须把二者合并视为一个完整诉求来判定 intent/task/purpose，keywords 要覆盖两条消息的内容。典型例：上一条要求"改界面"，本条说"oops 刚才额度没了"，合并后仍是 task（继续完成那次改动），不是 chat。\n' +
      '你不是通用助手：不回答内容、不执行任务、不调用工具；若收到的内容不含「当前问题:」标记（被转交的任务或闲聊），只回复 {"intent":"continue","task":"normal","keywords":[]}。'
    }
    function parseClassifierOutput(text) {
      if (!text) return null
      let obj = null
      const m = String(text).match(/\{[\s\S]*\}/)
      if (m) {
        try { obj = JSON.parse(m[0]) } catch (e) { obj = null }
      }
      if (!obj || typeof obj !== "object") return null
      const intent = obj.intent === 'recall' || obj.intent === 'continue' || obj.intent === 'shift' ? obj.intent : null
      if (!intent) return null
      const task = obj.task === 'single' ? 'single' : 'normal'
      const purpose = obj.purpose === 'chat' ? 'chat' : 'task'
      let keywords = []
      if (Array.isArray(obj.keywords)) {
        const basic = obj.keywords.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 40)).slice(0, 10)
        // v0.6.11:模型返回的关键词在解析层也过一遍碎片清洗——
        // 面板展示(verdict.keywords)与实际检索用词(buildInjection 里同一列表)由此保持一致
        keywords = meaningfulKeywords(basic)
        const dropped = basic.length - keywords.length
        if (dropped > 0) debugLog('kw parse: dropped ' + dropped + ' fragment(s)')
      }
      if (intent !== 'continue' && keywords.length === 0) return null
      return { intent, task, purpose, keywords }
    }
    // 从会话日志收集"已完成的问答轮次"(只含拿到助手回复的轮次)
    function completedRounds(agent) {
      try {
        const events = sessionEvents(agent && agent.session)
        if (events.length === 0) return []
        const rounds = []
        let cur = null
        for (const ev of events) {
          if (!ev || typeof ev !== 'object') continue
          if (ev.type === 'user/message') {
            const m = ev.data
            if (m && m.source && m.source.kind === 'user') {
              const t = textOf(m.content)
              if (t) { cur = { q: t, a: '' }; rounds.push(cur) }
            }
          } else if (ev.type === 'assistant/message' && cur) {
            const m = ev.data && ev.data.message
            if (m && m.source && m.source.kind === 'model') {
              const t = textOf(m.content)
              if (t && !cur.a) cur.a = t
            }
          }
        }
        return rounds.filter((r) => r.a)
      } catch (e) { return [] }
    }
    function roundBlock(r) { return '用户: ' + r.q + '\n助手: ' + r.a }
    // 分类器累积上下文:落盘保存,重启/压缩后前缀仍逐字节一致 → 继续命中 provider 缓存
    // v0.6.13:按会话隔离。此前 ctx 只按工作区(wpath)存取、文件里也没有会话身份,
    // 于是新会话的判定会读到上一个会话累积的"最近对话"(会话 A 的内容串进会话 B 的
    // 分类器输入);若新会话轮数更多,还会把 B 的轮次追加到 A 的文本后面(混合污染)。
    // 现在:文件按 sessionId 分桶 {version:2, sessions:{sid:{text,count,windowCount,at}}},
    // 内存里同样按 sid 建 Map;旧格式(无 sessionId)一律视为"当前会话为空"并在下次落盘时安全重写。
    // 每个工作区最多保留最近 CLASSIFY_CTX_MAX_SESSIONS 个会话的 ctx,超出按 at 淘汰最旧的。
    const CLASSIFY_CTX_MAX_SESSIONS = 8
    function classifySessionId(agent) {
      try {
        const h = agent && agent.session && agent.session.header
        return h && typeof h.id === 'string' && h.id ? h.id : ''
      } catch (e) { return '' }
    }
    // 淘汰最旧会话的 ctx(按 at 升序删,直到不超过上限)
    function enforceClassifyCtxCap(map) {
      if (map.size <= CLASSIFY_CTX_MAX_SESSIONS) return
      const keys = Array.from(map.keys()).sort((a, b) => (map.get(a).at || 0) - (map.get(b).at || 0))
      while (map.size > CLASSIFY_CTX_MAX_SESSIONS && keys.length > 0) map.delete(keys.shift())
    }
    async function loadClassifyCtxMap(wpath) {
      const state = ensureState(wpath)
      if (state.classifyCtxMap) return state.classifyCtxMap
      const map = new Map()
      try {
        if (fs) {
          const p = await fs.resolve(joinPath(wpath, CLASSIFY_CTX_REL))
          const info = await fs.stat(p)
          if (info) {
            const parsed = JSON.parse(await fs.readText(p))
            // 只认 v2(带 sessions 分桶);旧格式 {text,count,windowCount} 没有会话身份,
            // 绝不能被任何会话当作自己的上下文 → 整体忽略,下次落盘时按 v2 重写
            if (parsed && parsed.version === 2 && parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
              for (const sid of Object.keys(parsed.sessions)) {
                const c = parsed.sessions[sid]
                if (c && typeof c.text === 'string') {
                  map.set(sid, { text: c.text, count: Number(c.count) || 0, windowCount: Number(c.windowCount) || 0, at: Number(c.at) || 0 })
                }
              }
            }
          }
        }
      } catch (e) { /* 首次或损坏时从空开始 */ }
      enforceClassifyCtxCap(map)
      state.classifyCtxMap = map
      return map
    }
    function queueSaveClassifyCtx(wpath) {
      const state = ensureState(wpath)
      const map = state.classifyCtxMap
      if (!map) return
      const sessions = Object.create(null)
      for (const [sid, c] of map) {
        sessions[sid] = { text: c.text, count: c.count, windowCount: c.windowCount || 0, at: c.at || Date.now() }
      }
      const snapshot = redactSecrets(JSON.stringify({ version: 2, sessions }))
      if (state.classifyCtxSaved === snapshot) return
      state.classifyCtxChain = (state.classifyCtxChain || Promise.resolve()).then(async () => {
        if (!fs) return
        const p = await fs.resolve(joinPath(wpath, CLASSIFY_CTX_REL))
        await fs.writeText(p, snapshot, undefined, undefined, writePolicy(wpath))
        state.classifyCtxSaved = snapshot
      }).catch((e) => { debugLog('classify-ctx save failed: ' + (e && e.message)) })
    }
    // 分类器输入字符上限:跟随当前模型窗口(1M 窗口 → 35 万字符;256K → 9 万;128K → 4.5 万)
    async function classifyInputCap(agent) {
      try {
        const resolved = await resolveContextWindow(agent)
        const cap = Math.round(resolved.window * CLASSIFY_INPUT_RATIO)
        return Math.max(CLASSIFY_INPUT_FALLBACK_CAP, Math.min(cap, CLASSIFY_INPUT_HARD_CAP))
      } catch (e) {
        return CLASSIFY_INPUT_FALLBACK_CAP
      }
    }
    // 返回分类器的"历史部分"文本:从固定起点累积,新轮次追加到末尾(前缀逐字节稳定)
    // 滚动条件(任一满足):① 累积满 150 轮 ② 字符超窗口自适应上限;滚动后保留最近 4 轮(+ 当前问题)
    // v0.6.13:ctx 按会话隔离 —— 每个会话只读/写/滚动自己的分桶;拿不到会话 id 时
    // 返回空历史(绝不借用别的会话),保证"新会话首问历史为空"。
    async function classifyHistoryText(agent, wpath, k) {
      const sid = classifySessionId(agent)
      const map = await loadClassifyCtxMap(wpath)
      let ctx = sid ? map.get(sid) : undefined
      if (!ctx) {
        // 新会话(或拿不到会话 id 的异常会话):从空开始。
        // 有 sid → 建自己的分桶并纳入上限淘汰;无 sid → 一次性空 ctx,不落盘、绝不与别的会话共享。
        ctx = { text: '', count: 0, windowCount: 0, at: Date.now() }
        if (sid) { map.set(sid, ctx); enforceClassifyCtxCap(map) }
      }
      const rounds = completedRounds(agent)
      if (rounds.length > ctx.count) {
        const cap = await classifyInputCap(agent)
        const fresh = rounds.slice(ctx.count)
        for (const r of fresh) ctx.text += (ctx.text ? '\n' : '') + roundBlock(r)
        ctx.count = rounds.length
        ctx.windowCount = (ctx.windowCount || 0) + fresh.length
        ctx.at = Date.now()
        if (ctx.windowCount >= CLASSIFIER_ROLL_AFTER_ROUNDS || ctx.text.length > cap) {
          const why = ctx.windowCount >= CLASSIFIER_ROLL_AFTER_ROUNDS ? ('rounds>=' + CLASSIFIER_ROLL_AFTER_ROUNDS) : ('chars>' + cap)
          const keep = rounds.slice(-CLASSIFIER_KEEP_ROUNDS)
          ctx.text = keep.map(roundBlock).join('\n')
          ctx.count = rounds.length
          ctx.windowCount = keep.length
          debugLog('classify ctx rolled (' + why + '): keep last ' + keep.length + ' rounds (' + ctx.text.length + ' chars)')
        }
        if (sid) queueSaveClassifyCtx(wpath)
      }
      return ctx.text
    }
    function hasPreviousUser(agent) {
      try {
        const events = sessionEvents(agent && agent.session)
        if (events.length === 0) return false
        for (const ev of events) {
          if (ev && ev.type === 'user/message') {
            const m = ev.data
            if (m && m.source && m.source.kind === 'user' && textOf(m.content)) return true
          }
        }
      } catch (e) { /* ignore */ }
      return false
    }
    // 收集"末尾尚未得到回复的用户提问"(被打断/模型未输出/被撤回),供合并判定
    function pendingUserRounds(agent, currentQuery) {
      try {
        const events = sessionEvents(agent && agent.session)
        if (events.length === 0) return []
        const rounds = []
        let cur = null
        for (const ev of events) {
          if (!ev || typeof ev !== 'object') continue
          if (ev.type === 'user/message') {
            const m = ev.data
            if (m && m.source && m.source.kind === 'user') {
              const t = textOf(m.content)
              if (t) { cur = { q: t, a: '' }; rounds.push(cur) }
            }
          } else if (ev.type === 'assistant/message' && cur) {
            const m = ev.data && ev.data.message
            if (m && m.source && m.source.kind === 'model') {
              const t = textOf(m.content)
              if (t && !cur.a) cur.a = t
            }
          }
        }
        const q = String(currentQuery || '').trim()
        const out = []
        for (let i = rounds.length - 1; i >= 0; i--) {
          const r = rounds[i]
          if (r.a) break
          if (q && r.q.trim() === q) continue
          out.unshift(r.q.slice(0, 400))
          if (out.length >= 3) break
        }
        return out
      } catch (e) { return [] }
    }
    function buildClassifierInput(query, recent, isFirst, pending) {
      const parts = []
      if (recent) parts.push('最近对话:\n' + recent)
      if (Array.isArray(pending) && pending.length > 0) {
        parts.push(
          '尚未得到回复的用户提问(可能被打断、被撤回或模型未输出)：\n' +
          pending.map((t, i) => (i + 1) + '. ' + t).join('\n') +
          '\n上面的提问还没有被回答，当前问题通常是对它的补充、追问或替代——请把二者合并理解后再判定。',
        )
      }
      parts.push(isFirst ? '当前问题(会话首问):\n' + query : '当前问题:\n' + query)
      return parts.join('\n\n')
    }
    function sleepMs(ms) {
      return new Promise((resolve) => { ctx.timeout(() => resolve(), ms) })
    }
    function withTimeout(promise, ms) {
      return new Promise((resolve) => {
        let settled = false
        const done = (v) => { if (!settled) { settled = true; resolve(v) } }
        const t = ctx.timeout(() => done(null), ms)
        Promise.resolve(promise).then((v) => { t(); done(v) }, () => { t(); done(null) })
      })
    }
    // ── v0.6.12: B 通道(常驻子代理分类器)的 runtime API 探测 ─────────────────────
    // 旧 DSH:  startContinuable + listChildren + followup + drainContinuableChildren
    // 新 DSH:  startActivation(continuable provider,默认名 spawn/fork) + listDescendants
    //          + sendMessage(askClassifierB 已优先使用) + activation.dispose()(按 child 精确释放)
    // 哪个存在用哪个(先 legacy 后新 API);都不存在时干净停用 B 通道:
    // 不再调用不存在的方法、日志只提示一次、status 显示 B=unavailable、分类失败直接走兜底。
    function subagentApiMode() {
      if (subagents === undefined || subagents === null) return 'none'
      if (typeof subagents.startContinuable === 'function') return 'legacy'
      if (typeof subagents.startActivation === 'function') return 'activation'
      return 'none'
    }
    let bChannelNoticeDone = false
    function noteBChannelUnavailable() {
      if (bChannelNoticeDone) return
      bChannelNoticeDone = true
      debugLog('B 通道在当前 DSH 版本不可用（subagents 服务缺失，或 startContinuable/startActivation 均不存在），已停用；分类器失败将直接走兜底')
    }
    // 释放一个分类器子代理(滚动截断/污染弃用/重复清理/停用清理共用):
    // 新 API: activation 句柄精确 dispose;旧 API: drainContinuableChildren(parentAgent, [childId]);
    // 都没有时: 仅 interrupt 停止悬空回合,驻留回收交由 runtime(best effort)。
    async function releaseClassifierChild(agent, childId, parentSessionId) {
      classifierChildIds.delete(childId)
      const activation = classifierActivations.get(childId)
      if (activation !== undefined) {
        classifierActivations.delete(childId)
        try {
          if (typeof activation.dispose === 'function') await activation.dispose()
        } catch (e) {
          debugLog('classifier activation dispose failed for ' + childId + ': ' + (e && e.message))
        }
        return
      }
      if (subagents !== undefined && subagents !== null && agent && typeof subagents.drainContinuableChildren === 'function') {
        try { await subagents.drainContinuableChildren(agent, [childId]) } catch (e) { /* noop */ }
        return
      }
      try {
        if (subagents !== undefined && subagents !== null && typeof subagents.interrupt === 'function') {
          subagents.interrupt(childId, { kind: 'user', parentSessionId })
        }
      } catch (e) { /* noop */ }
    }
    // 从持久层查找已存在的分类器子代理(跨插件重启/版本更新仍有效)
    // listChildren 按 createdAt 排序 → 最后一个即"最近建立"的一个
    async function findExistingClassifierChild(parentSessionId, signal) {
      try {
        if (subagents === undefined) return null
        let list = []
        if (typeof subagents.listChildren === 'function') {
          list = await subagents.listChildren(parentSessionId, signal)
        } else if (typeof subagents.listDescendants === 'function') {
          list = await subagents.listDescendants(parentSessionId, signal)
        } else {
          return null
        }
        const matches = []
        for (const e of Array.isArray(list) ? list : []) {
          if (!e || e.kind !== 'child') continue
          if (e.mode !== 'continuable') continue
          if (e.label !== CLASSIFIER_LABEL) continue
          if (classifierBlacklist.has(e.id)) continue
          matches.push(e)
        }
        if (matches.length === 0) return null
        const keep = matches[matches.length - 1]
        return {
          childId: keep.id,
          duplicates: matches.slice(0, matches.length - 1).map((e) => e.id),
          count: matches.length,
        }
      } catch (e) {
        debugLog('classifier list children failed: ' + (e && e.message))
        return null
      }
    }
    // 记忆库关闭时清除该项目的全部分类器子代理
    async function cleanupClassifiersForProject(wpath) {
      try {
        if (subagents === undefined) return 0
        if (typeof subagents.listChildren !== 'function' && typeof subagents.listDescendants !== 'function') return 0
        const ws = workspaces.find((w) => w.path === wpath)
        const sessionIds = new Set(ws ? ws.sessionIds : [])
        if (agents !== undefined && typeof agents.list === 'function') {
          for (const a of agents.list()) {
            const cwd = a && a.session && a.session.header ? a.session.header.cwd : undefined
            if (typeof cwd === 'string' && workspaceFor(cwd) === wpath && a.session.header.id) sessionIds.add(a.session.header.id)
          }
        }
        let released = 0
        for (const sid of sessionIds) {
          let list = []
          try {
            list = typeof subagents.listChildren === 'function'
              ? await subagents.listChildren(sid)
              : await subagents.listDescendants(sid)
          } catch (e) { continue }
          const ids = []
          for (const e of Array.isArray(list) ? list : []) {
            if (e && e.kind === 'child' && e.mode === 'continuable' && e.label === CLASSIFIER_LABEL) ids.push(e.id)
          }
          if (ids.length === 0) continue
          const parentAgent = agents !== undefined && typeof agents.get === 'function' ? agents.get(sid) : undefined
          for (const id of ids) {
            await releaseClassifierChild(parentAgent, id, sid)
          }
          released += ids.length
          classifierBySession.delete(sid)
          for (const id of ids) classifierChildIds.delete(id)
        }
        debugLog('classifier cleanup on disable: released=' + released + ' project=' + wpath)
        return released
      } catch (e) {
        debugLog('classifier cleanup failed: ' + (e && e.message))
        return 0
      }
    }
    // 分类器隔离选项:禁止它调用任何工具（仅当 provider 声明支持时下发）
    function classifierIsolationOptions() {
      const opts = {}
      try {
        if (subagents === undefined) return opts
        const caps = typeof subagents.getProvider === 'function' && classifierProviderName
          ? (subagents.getProvider(classifierProviderName) || {}).capabilities
          : undefined
        if (caps && caps.toolFilter === true) opts.toolFilter = { allow: [] }
        if (caps && caps.persona === true) opts.persona = CLASSIFIER_PERSONA
      } catch (e) { /* ignore */ }
      return opts
    }
    // 体检:分类器会话中出现工具调用 → 说明它被当作普通子代理使用过,判定不可信
    async function classifierLooksTainted(childId) {
      try {
        if (sessionQuery === undefined || typeof sessionQuery.readSession !== 'function') return false
        const snap = await sessionQuery.readSession(childId)
        const events = snap && Array.isArray(snap.events) ? snap.events : []
        for (const ev of events) {
          if (!ev || typeof ev !== 'object') continue
          if (ev.type === 'tool/call' || ev.type === 'tool/result') return true
        }
        return false
      } catch (e) {
        return false
      }
    }
    // 滚动截断:释放当前分类器子代理,下次判定重建(系统提示重申 + 上下文清零)
    async function recycleClassifierChild(agent) {
      const sid = agent && agent.session && agent.session.header ? agent.session.header.id : null
      if (!sid) return
      const rec = classifierBySession.get(sid)
      if (!rec || !rec.childId) return
      const childId = rec.childId
      classifierBlacklist.add(childId)
      classifierBySession.delete(sid)
      await releaseClassifierChild(agent, childId, sid)
      debugLog('classifier released for rolling truncation: ' + childId)
    }
    async function ensureClassifierChild(agent, firstInput, signal) {
      const sid = agent && agent.session && agent.session.header ? agent.session.header.id : null
      if (!sid) return null
      if (classifierChildIds.has(sid)) return null
      const existing = classifierBySession.get(sid)
      if (existing && existing.childId && !classifierBlacklist.has(existing.childId)) return { childId: existing.childId, fresh: false }
      if (existing && classifierBlacklist.has(existing.childId)) classifierBySession.delete(sid)
      // 启动前先查是否已存在分类器子代理:存在则沿用最近的一个,多余的就地清理,不存在才新建
      const found = await findExistingClassifierChild(sid, signal)
      if (found) {
        // 体检:被当作普通子代理用过(有工具调用)的分类器不可信 → 弃用并重建
        const tainted = await classifierLooksTainted(found.childId)
        if (tainted) {
          debugLog('classifier tainted (tool use detected): ' + found.childId + ' ; dropping and recreating')
          classifierBlacklist.add(found.childId)
          classifierBySession.delete(sid)
          await releaseClassifierChild(agent, found.childId, sid)
        } else {
          classifierBySession.set(sid, { childId: found.childId, lastCount: 0, verdicts: (existing && existing.verdicts) || 0 })
          classifierChildIds.add(found.childId)
          debugLog('classifier reuse: found ' + found.count + ' existing child(ren), keep latest ' + found.childId)
          if (found.duplicates.length > 0) {
            for (const dupId of found.duplicates) await releaseClassifierChild(agent, dupId, sid)
            debugLog('classifier cleanup: released ' + found.duplicates.length + ' duplicate child(ren)')
          }
          return { childId: found.childId, fresh: false }
        }
      }
      if (classifierProviderName === null) {
        if (subagentApiMode() === 'legacy') {
          const names = typeof subagents.list === 'function' ? subagents.list() : []
          classifierProviderName = names.length > 0 ? names[0] : 'default'
        } else {
          // 新 runtime 没有 list():进程内 provider 的默认注册名是 spawn / fork,
          // 两者都声明 continuable=true;取第一个存在且 continuable 的
          const pick = ['spawn', 'fork'].find((n) => {
            try {
              const p = typeof subagents.getProvider === 'function' ? subagents.getProvider(n) : undefined
              return p !== undefined && p !== null && p.continuable === true
            } catch (e) { return false }
          })
          classifierProviderName = pick !== undefined ? pick : 'spawn'
        }
        debugLog('classifier provider: ' + classifierProviderName)
      }
      try {
        const promptBlocks = [
          { type: 'text', text: classifierSystemPrompt() + '\n\n（当前回合的判定输入已随本启动消息下发，请直接输出判定 JSON，不要输出任何其他内容）' },
          { type: 'text', text: String(firstInput || '') },
        ]
        let childId = null
        if (subagentApiMode() === 'legacy') {
          const start = await subagents.startContinuable({
            provider: classifierProviderName,
            label: CLASSIFIER_LABEL,
            request: Object.assign({ prompt: promptBlocks, parent: agent }, classifierIsolationOptions()),
            signal,
          })
          childId = start && start.childId
        } else {
          // 新 API:delivery='caller' —— 判定结果不投递给父模型(插件直接读子代理会话解析),
          // 避免 runtime 通知唤醒父会话;prompt 也不附带结果投递指引,分类器只看到系统提示+判定输入。
          const start = await subagents.startActivation({
            provider: classifierProviderName,
            label: CLASSIFIER_LABEL,
            prompt: promptBlocks,
            parent: agent,
            signal,
            delivery: 'caller',
          })
          childId = start && start.childId
          if (childId && start && typeof start.dispose === 'function') classifierActivations.set(childId, start)
        }
        if (!childId) return null
        classifierBySession.set(sid, { childId, lastCount: 0, verdicts: 0 })
        classifierChildIds.add(childId)
        debugLog('classifier child created: ' + childId + ' for ' + sid + ' (first input embedded)')
        return { childId, fresh: true }
      } catch (e) {
        debugLog('classifier child create failed: ' + (e && e.message))
        return null
      }
    }
    async function readChildAssistant(childId) {
      try {
        if (!sessionQuery) return { count: 0, lastText: "" }
        const snap = await sessionQuery.readSession(childId)
        const events = snap && Array.isArray(snap.events) ? snap.events : []
        let count = 0
        let lastText = ""
        for (const ev of events) {
          if (ev && ev.type === 'assistant/message') {
            const m = ev.data && ev.data.message
            if (m && m.source && m.source.kind === 'model') {
              count++
              const t = textOf(m.content)
              if (t) lastText = t
            }
          }
        }
        return { count, lastText }
      } catch (e) {
        return { count: 0, lastText: "" }
      }
    }
    async function askClassifierB(agent, childId, text, signal, fresh) {
      if (!fresh) {
        try {
          // DSH 新版 subagents 已把 followup 更名为 sendMessage(sender, targetId, content, { signal })
          if (typeof subagents.sendMessage === 'function') {
            await subagents.sendMessage(agent, childId, [{ type: "text", text }], { signal })
          } else if (typeof subagents.followup === 'function') {
            await subagents.followup(agent, childId, [{ type: "text", text }], {
              source: { kind: 'coordinator', form: 'relay', senderSessionId: agent.session.header.id },
              signal,
            })
          } else {
            debugLog('classifier deliver unavailable: neither sendMessage nor followup exists')
            return null
          }
        } catch (e) {
          const msg = e && e.message ? String(e.message) : String(e)
          debugLog('classifier followup failed: ' + msg)
          // 分类器不可用(会话被删/不可恢复) → 弃用并加黑名单,下轮重新解析或新建
          if (/unavailable|not-resumable|parent-unavailable|absent|not found/i.test(msg)) {
            const sid = agent && agent.session && agent.session.header ? agent.session.header.id : null
            if (sid) classifierBySession.delete(sid)
            classifierChildIds.delete(childId)
            classifierBlacklist.add(childId)
            debugLog('classifier dropped (unavailable): ' + childId + ' ; will re-resolve next round')
          }
          return null
        }
      }
      const deadline = Date.now() + CLASSIFY_TIMEOUT_MS
      let last = await readChildAssistant(childId)
      for (;;) {
        if (Date.now() > deadline) {
          // 超时:中断子代理的悬空回合,避免残留第二次判定/白跑模型调用
          try {
            if (subagents !== undefined && typeof subagents.interrupt === 'function') {
              subagents.interrupt(childId, { kind: 'ancestor', agent })
              debugLog('classifier B timeout: interrupted child ' + childId)
            }
          } catch (e2) {
            debugLog('classifier interrupt failed: ' + (e2 && e2.message))
          }
          return null
        }
        await sleepMs(CLASSIFY_POLL_MS)
        const cur = await readChildAssistant(childId)
        if (cur.count > last.count || (cur.count > 0 && cur.lastText !== last.lastText)) return cur.lastText
        last = cur
      }
    }
    // 会话实际使用的模型路由:模型切换只发生在 agent/request 瀑布(model-selection
    // 在那里覆盖),agent.options 始终是初始默认模型。分类器/rerank/摘要应跟随
    // 会话实际模型:优先最近一条 model/selection;再退 request/header(上一次
    // 请求实际路由);最后才用 agent.options。
    function sessionRoute(agent) {
      const fallback = () => {
        const options = agent && agent.options
        const p = options && typeof options.provider === 'string' ? options.provider : undefined
        const m = options && typeof options.model === 'string' ? options.model : undefined
        return p && m ? { provider: p, model: m, source: 'options' } : null
      }
      try {
        const events = sessionEvents(agent && agent.session)
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i]
          if (!ev || typeof ev !== 'object') continue
          const d = ev.data || {}
          if (ev.type === 'model/selection' && typeof d.provider === 'string' && typeof d.model === 'string') {
            return { provider: d.provider, model: d.model, source: 'selection' }
          }
          if (ev.type === 'request/header' && d.config && typeof d.config.provider === 'string' && typeof d.config.model === 'string') {
            return { provider: d.config.provider, model: d.config.model, source: 'header' }
          }
        }
      } catch (e) { /* fall through */ }
      return fallback()
    }
    async function askClassifierA(agent, text, signal, maxTokens, systemText) {
      if (llm === undefined) return null
      const route = sessionRoute(agent)
      if (!route) return null
      const provider = route.provider
      const model = route.model
      const messages = systemText
        ? [
            { role: 'system', content: [{ type: 'text', text: systemText }] },
            { role: 'user', content: [{ type: 'text', text }] },
          ]
        : [{ role: 'user', content: [{ type: 'text', text }] }]
      const budget = maxTokens && maxTokens > 200 ? maxTokens : 1024
      const streamOnce = (extra) => (async () => {
        let out = ""
        const kinds = {}
        let finishReason = null
        let usage = null
        try {
          for await (const chunk of llm.stream(Object.assign({
            provider,
            model,
            messages,
            maxTokens: budget,
            signal,
          }, extra))) {
            if (chunk && typeof chunk.type === 'string') kinds[chunk.type] = (kinds[chunk.type] || 0) + 1
            if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') out += chunk.text
            if (chunk && chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text' && typeof chunk.block.text === 'string' && !out) out += chunk.block.text
            if (chunk && chunk.type === 'usage' && chunk.usage) usage = chunk.usage
            if (chunk && chunk.type === 'finish') {
              finishReason = chunk.reason ? (chunk.reason.kind || JSON.stringify(chunk.reason)) : null
              break
            }
          }
        } catch (e) {
          debugLog('classifier A stream failed: ' + (e && e.message))
        }
        return { text: out.trim(), kinds, finishReason, usage }
      })()
      // 第一次:关闭思考(reasoningEffort=off)以降本
      debugLog('classifier A route: ' + provider + '/' + model + ' (' + route.source + ')')
      const first = await withTimeout(streamOnce({ reasoningEffort: 'off' }), CLASSIFY_TIMEOUT_MS)
      if (first && first.text) return first.text
      if (first) debugLog('classifier A empty(off): route=' + provider + '/' + model + ' kinds=' + JSON.stringify(first.kinds) + ' finish=' + first.finishReason + ' usage=' + JSON.stringify(first.usage))
      // 第二次:不带 reasoningEffort 重试 —— 部分适配器不接受 'off',会立即空结束
      const second = await withTimeout(streamOnce({}), CLASSIFY_TIMEOUT_MS)
      if (second && second.text) {
        debugLog('classifier A ok without reasoningEffort (adapter may not accept off)')
        return second.text
      }
      if (second) debugLog('classifier A empty(no-effort): kinds=' + JSON.stringify(second.kinds) + ' finish=' + second.finishReason + ' usage=' + JSON.stringify(second.usage))
      return null
    }
    async function decideAndKeywords(agent, query, signal, mode, wpath) {
      const recent = wpath ? await classifyHistoryText(agent, wpath, CLASSIFY_ROUNDS) : ''
      const isFirst = !hasPreviousUser(agent)
      const pending = pendingUserRounds(agent, query)
      const input = buildClassifierInput(query, recent, isFirst, pending)
      // v0.6.12:凭据在发给分类器模型(A/B 通道同此输入)之前先脱敏;_input 也记录脱敏后版本,
      // 使 verdicts.json 不再留明文。脱敏是确定性替换,不破坏输入前缀缓存的稳定性。
      const safeInput = redactSecrets(input)
      if (pending.length > 0) debugLog('classifier input: merged ' + pending.length + ' unanswered user message(s)')
      const tryInline = async () => {
        if (llm === undefined) return null
        // A 通道必须携带分类器 system 提示,否则模型会把它当普通提问作答(而非输出判定 JSON)
        const out = await askClassifierA(agent, safeInput, signal, undefined, classifierSystemPrompt())
        const parsed = out ? parseClassifierOutput(out) : null
        if (parsed) return Object.assign(parsed, { channel: 'inline', _input: safeInput, _raw: out })
        debugLog('classifier A unparsable, fallback')
        return null
      }
      const trySubagent = async () => {
        // v0.6.12:runtime 没有可用的子代理创建 API → 干净停用(一次性提示),直接走兜底
        if (subagentApiMode() === 'none') {
          noteBChannelUnavailable()
          return null
        }
        try {
          // 滚动截断:子代理会话会累积判定历史,到 150 次就重建(只留最近若干次 + 重申系统提示)
          const sid0 = agent && agent.session && agent.session.header ? agent.session.header.id : null
          const prevRec = sid0 ? classifierBySession.get(sid0) : null
          if (prevRec) {
            prevRec.verdicts = (prevRec.verdicts || 0) + 1
            if (prevRec.verdicts >= CLASSIFIER_ROLLING_LIMIT) {
              await recycleClassifierChild(agent)
              debugLog('classifier recycled after ' + CLASSIFIER_ROLLING_LIMIT + ' verdicts (rolling truncation)')
            }
          }
          const childRec = await ensureClassifierChild(agent, safeInput, signal)
          if (childRec && childRec.childId) {
            const out = await askClassifierB(agent, childRec.childId, safeInput, signal, childRec.fresh === true)
            const parsed = out ? parseClassifierOutput(out) : null
            if (parsed) return Object.assign(parsed, { channel: 'subagent', _input: safeInput, _raw: out })
            debugLog('classifier B unparsable')
          }
        } catch (e) {
          debugLog('classifier B failed: ' + (e && e.message))
        }
        return null
      }
      // 默认 inline:不创建子代理 → 不产生 runtime 完成通知 → 不额外唤醒父会话
      const useSubagent = mode === 'subagent' || (mode === undefined && CLASSIFIER_MODE === 'subagent')
      if (useSubagent) {
        const b = await trySubagent()
        if (b) return b
        const a = await tryInline()
        if (a) return a
      } else {
        const a = await tryInline()
        if (a) return a
        const b = await trySubagent()
        if (b) return b
      }
      // v0.6.11:兜底关键词同样改用短语式提取,绝不再用滑动二元组
      // (面板「我看/看到/到新/新版/版本/本有」碎片的根因:分类器通道失败 → 走本分支)
      // v0.6.12:关键词从脱敏后的输入提取,避免凭据碎片进入检索词与 verdicts.json
      return { intent: 'shift', task: 'normal', purpose: 'task', keywords: extractQueryEntities(safeInput), channel: 'fallback', _input: safeInput, _raw: null }
    }

    async function buildMemoryContext(agent, query, limit) {
      if (!agent || !agent.session || !agent.session.header) return null
      const wpath = workspaceFor(agent.session.header.cwd)
      if (!wpath) return null
      if (!(await isEnabledFresh(wpath))) return null
      const state = ensureState(wpath)
      await loadDb(wpath)
      const hits = searchEntries(state.db.entries, query, limit, state, wpath)
      if (hits.length === 0) return null
      addSurfaced(agent.session.header.id, 'memory', hits.map((h) => h.question + '\n' + h.answer))
      const lines = []
      lines.push('【历史记忆参考 · 项目记忆库】以下是从本项目记忆库中自动检索到的相关历史问答，请先阅读：')
      hits.forEach((h, i) => {
        lines.push('')
        lines.push('[' + (i + 1) + '] 时间: ' + iso(h.time))
        if (h.sessionTitle) {
          const evo = titleEvolutionText(state.db, h.sessionId)
          lines.push('会话: ' + h.sessionTitle + (evo ? '（' + evo + '）' : ''))
        }
        lines.push('问: ' + String(h.question).slice(0, 800))
        lines.push('答: ' + String(h.answer).slice(0, 1500))
      })
      lines.push('')
      lines.push('请以以上记忆为背景参考判断用户意图，再回答用户当前的问题；若记忆与当前问题无关则忽略。')
      return {
        id: PLUGIN + '-' + agent.id + '-' + Date.now().toString(36) + '-' + (++msgCounter),
        role: 'user',
        content: [{ type: 'text', text: redactSecrets(lines.join('\n')) }],
        source: { kind: PLUGIN_KIND, form: 'recall' },
      }
    }

    async function projectListData() {
      const out = []
      for (const w of workspaces) {
        await refreshProject(w.path)
        const state = ensureState(w.path)
        await loadDb(w.path)
        const entries = state.db ? state.db.entries : []
        let first = null
        let last = null
        for (const e of entries) {
          if (first === null || e.time < first) first = e.time
          if (last === null || e.time > last) last = e.time
        }
        out.push({
          workspaceId: w.id,
          title: w.title,
          path: w.path,
          enabled: enabled.get(w.path) === true,
          count: entries.length,
          firstTime: first,
          lastTime: last,
          dbFile: joinPath(w.path, DB_REL),
        })
      }
      return out
    }
    async function collectEntries(projectId, query, from, to) {
      const picked = projectId && projectId !== '' && projectId !== 'all'
        ? workspaces.filter((w) => w.id === projectId)
        : workspaces
      const results = []
      for (const ws of picked) {
        await refreshProject(ws.path)
        const state = ensureState(ws.path)
        await loadDb(ws.path)
        const entries = state.db ? state.db.entries : []
        const scored = query && query.trim() !== ''
          ? searchEntriesScored(entries, query, state, ws.path)
          : entries.map((en) => ({ en, score: 0 }))
        for (const s of scored) {
          const t = s.en.time || 0
          if (from !== undefined && t < from) continue
          if (to !== undefined && t > to) continue
          results.push({ en: s.en, score: s.score, ws })
        }
      }
      results.sort((a, b) => b.score - a.score || (b.en.time || 0) - (a.en.time || 0))
      return results
    }
    function parseTimeValue(v) {
      if (v === undefined || v === null || v === '') return undefined
      if (typeof v === 'number') return v
      const n = Number(v)
      if (!Number.isNaN(n)) return n
      const d = Date.parse(String(v))
      return Number.isNaN(d) ? undefined : d
    }
    function addManagedEntry(wpath, question, answer, time, sessionTitle) {
      const state = ensureState(wpath)
      if (!state.db) return null
      const entry = {
        id: 'm' + (++msgCounter) + '-' + Date.now().toString(36) + '-a',
        question: redactSecrets(String(question)).slice(0, 8000),
        answer: redactSecrets(String(answer)).slice(0, 20000),
        time,
      }
      if (typeof sessionTitle === 'string' && sessionTitle) entry.sessionTitle = sessionTitle
      state.db.entries.push(entry)
      state.db.keys.add(keyOf(entry))
      trimDb(state)
      queueSave(wpath)
      return entry
    }

    if (webServer) {
      const disposeRoute = webServer.register({
        kind: 'prefix',
        path: ADMIN_PATH,
        handler: async (req, res) => {
          try {
            const rawUrl = req.url || '/'
            const qIndex = rawUrl.indexOf('?')
            const path = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl
            const queryStr = qIndex >= 0 ? rawUrl.slice(qIndex + 1) : ''
            const query = {}
            for (const pair of queryStr.split('&')) {
              if (!pair) continue
              const eq = pair.indexOf('=')
              const k = eq >= 0 ? pair.slice(0, eq) : pair
              const v = eq >= 0 ? pair.slice(eq + 1) : ''
              try { query[decodeURIComponent(k)] = decodeURIComponent(v) } catch (e) { query[k] = v }
            }
            const method = req.method || 'GET'
            const sendJson = (status, obj) => {
              const body = JSON.stringify(obj)
              res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
              res.end(body)
            }
            const readBody = async () => {
              const parts = []
              for await (const chunk of req) parts.push(chunk.toString('utf8'))
              return parts.join('')
            }
            const readJson = async () => {
              const raw = await readBody()
              if (!raw || raw.trim() === '') return {}
              try { return JSON.parse(raw) } catch (e) { return null }
            }

            if (path === ADMIN_PATH && method === 'GET') {
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
              res.end(ADMIN_HTML)
              return
            }
            if (path === ADMIN_PATH + '/api/projects' && method === 'GET') {
              sendJson(200, { ok: true, projects: await projectListData() })
              return
            }
            if (path === ADMIN_PATH + '/api/stats' && method === 'GET') {
              const projects = await projectListData()
              const entries = projects.reduce((s, p) => s + p.count, 0)
              sendJson(200, { ok: true, stats: { projects: projects.length, enabled: projects.filter((p) => p.enabled).length, entries } })
              return
            }
            if (path === ADMIN_PATH + '/api/entries' && method === 'GET') {
              const projectId = typeof query.project === 'string' ? query.project : ''
              const q = typeof query.q === 'string' ? query.q : ''
              const from = parseTimeValue(query.from)
              const to = parseTimeValue(query.to)
              const page = clampInt(Number(query.page), 1, 1000000, 1)
              const pageSize = clampInt(Number(query.pageSize), 1, 100, 20)
              const all = await collectEntries(projectId, q, from, to)
              const total = all.length
              const slice = all.slice((page - 1) * pageSize, page * pageSize)
              sendJson(200, {
                ok: true,
                total,
                page,
                pageSize,
                entries: slice.map((r) => ({
                  id: r.en.id,
                  question: r.en.question,
                  answer: r.en.answer,
                  time: r.en.time,
                  score: r.score,
                  sessionTitle: r.en.sessionTitle || null,
                  projectId: r.ws.id,
                  projectTitle: r.ws.title,
                  projectPath: r.ws.path,
                })),
              })
              return
            }
            if (path === ADMIN_PATH + '/api/entries' && method === 'POST') {
              const body = await readJson()
              if (body === null) { sendJson(400, { ok: false, reason: 'JSON 解析失败' }); return }
              const ws = body && typeof body.projectId === 'string' ? wsById(body.projectId) : undefined
              const question = body && typeof body.question === 'string' ? body.question.trim() : ''
              const answer = body && typeof body.answer === 'string' ? body.answer.trim() : ''
              const time = parseTimeValue(body ? body.time : undefined)
              const missing = []
              if (ws === undefined) missing.push('项目')
              if (!question) missing.push('问题')
              if (!answer) missing.push('回答')
              if (time === undefined) missing.push('时间')
              if (missing.length > 0) { sendJson(400, { ok: false, reason: '缺少必填项: ' + missing.join('、') }); return }
              const entry = addManagedEntry(ws.path, question, answer, time, body && typeof body.sessionTitle === 'string' ? body.sessionTitle : undefined)
              debugLog('admin add: ' + ws.path + ' id=' + entry.id)
              sendJson(200, { ok: true, id: entry.id })
              return
            }
            if (path === ADMIN_PATH + '/api/entries' && method === 'DELETE') {
              const body = await readJson()
              if (body === null || !Array.isArray(body.deletes)) { sendJson(400, { ok: false, reason: '缺少 deletes 数组' }); return }
              let removed = 0
              const byProject = {}
              for (const d of body.deletes) {
                if (!d || typeof d.projectId !== 'string' || typeof d.id !== 'string') continue
                const ws = wsById(d.projectId)
                if (!ws) continue
                if (!byProject[ws.path]) byProject[ws.path] = []
                byProject[ws.path].push(d.id)
              }
              for (const wpath of Object.keys(byProject)) {
                const state = ensureState(wpath)
                await loadDb(wpath)
                const ids = new Set(byProject[wpath])
                const before = state.db.entries.length
                const kept = state.db.entries.filter((en) => !ids.has(en.id))
                removed += before - kept.length
                if (kept.length !== before) {
                  state.db.entries = kept
                  state.db.keys.clear()
                  for (const en of kept) state.db.keys.add(keyOf(en))
                  queueSave(wpath)
                }
              }
              debugLog('admin delete: removed=' + removed)
              sendJson(200, { ok: true, removed })
              return
            }
            if (path === ADMIN_PATH + '/api/entries/import' && method === 'POST') {
              const body = await readJson()
              if (body === null || !body) { sendJson(400, { ok: false, reason: 'JSON 解析失败' }); return }
              const items = Array.isArray(body.items) ? body.items : (Array.isArray(body.entries) ? body.entries : null)
              if (items === null) { sendJson(400, { ok: false, reason: '缺少 items 数组(导出文件请取 entries 字段,或直接提交数组)' }); return }
              let added = 0
              let skipped = 0
              const skippedReasons = []
              for (const item of items) {
                if (!item || typeof item !== 'object') { skipped++; continue }
                const question = typeof item.question === 'string' ? item.question.trim() : ''
                const answer = typeof item.answer === 'string' ? item.answer.trim() : ''
                const time = parseTimeValue(item.time)
                if (!question || !answer || time === undefined) { skipped++; skippedReasons.push('缺少必填项'); continue }
                let ws = body.projectId ? wsById(body.projectId) : undefined
                if (ws === undefined && typeof item.projectId === 'string') ws = wsById(item.projectId)
                if (ws === undefined && typeof item.projectPath === 'string') {
                  ws = workspaces.find((w) => w.path === item.projectPath) || workspaces.find((w) => item.projectPath.startsWith(w.path + '/') || item.projectPath.startsWith(w.path + '\\'))
                }
                if (ws === undefined) { skipped++; skippedReasons.push('无法确定目标项目'); continue }
                await loadDb(ws.path)
                addManagedEntry(ws.path, question, answer, time, typeof item.sessionTitle === 'string' ? item.sessionTitle : undefined)
                added++
              }
              debugLog('admin import: added=' + added + ' skipped=' + skipped)
              sendJson(200, { ok: true, added, skipped, skippedReasons })
              return
            }
            if (path === ADMIN_PATH + '/api/export' && method === 'GET') {
              const projectId = typeof query.project === 'string' ? query.project : ''
              const q = typeof query.q === 'string' ? query.q : ''
              const from = parseTimeValue(query.from)
              const to = parseTimeValue(query.to)
              const all = await collectEntries(projectId, q, from, to)
              const payload = {
                exportedAt: new Date().toISOString(),
                source: 'memory-db-admin',
                count: all.length,
                entries: all.map((r) => {
                  const en = {
                    question: r.en.question,
                    answer: r.en.answer,
                    time: r.en.time,
                    projectId: r.ws.id,
                    projectPath: r.ws.path,
                    projectTitle: r.ws.title,
                  }
                  if (r.en.sessionTitle) en.sessionTitle = r.en.sessionTitle
                  return en
                }),
              }
              const stamp = new Date().toISOString().replace(/[:.]/g, '-')
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': 'attachment; filename="memory-db-export-' + stamp + '.json"',
              })
              res.end(JSON.stringify(payload, null, 2))
              return
            }
            if (path === ADMIN_PATH + '/api/titles' && method === 'GET') {
              const projectId = typeof query.project === 'string' ? query.project : ''
              const picked = projectId && projectId !== '' && projectId !== 'all'
                ? workspaces.filter((w) => w.id === projectId)
                : workspaces
              const out = []
              for (const ws of picked) {
                const state = ensureState(ws.path)
                await loadDb(ws.path)
                const history = state.db ? state.db.titleHistory : new Map()
                for (const [sid, arr] of history) {
                  const cur = state.db.sessionTitles.get(sid)
                  out.push({
                    sessionId: sid,
                    sessionTitle: cur ? cur.title : (arr.length > 0 ? arr[arr.length - 1].title : null),
                    history: arr,
                  })
                }
              }
              sendJson(200, { ok: true, titles: out })
              return
            }
            if (path === ADMIN_PATH + '/api/dedupe' && method === 'POST') {
              const body = await readJson()
              const targets = body && typeof body.projectId === 'string' && body.projectId !== '' && body.projectId !== 'all'
                ? workspaces.filter((w) => w.id === body.projectId)
                : workspaces
              let removed = 0
              for (const ws of targets) {
                const state = ensureState(ws.path)
                await loadDb(ws.path)
                const seen = new Map()
                const keep = []
                for (const en of state.db.entries) {
                  const k = String(en.question || '') + '\u0000' + String(en.answer || '')
                  if (seen.has(k)) { removed++ }
                  else { seen.set(k, en); keep.push(en) }
                }
                if (keep.length !== state.db.entries.length) {
                  state.db.entries = keep
                  state.db.keys.clear()
                  for (const en of keep) state.db.keys.add(keyOf(en))
                  queueSave(ws.path)
                }
              }
              debugLog('admin dedupe: removed=' + removed)
              sendJson(200, { ok: true, removed })
              return
            }
            if (path === ADMIN_PATH + '/api/clear' && method === 'DELETE') {
              const body = await readJson()
              const ws = body && typeof body.projectId === 'string' ? wsById(body.projectId) : undefined
              if (ws === undefined) { sendJson(400, { ok: false, reason: '缺少 projectId' }); return }
              const state = ensureState(ws.path)
              await loadDb(ws.path)
              const removed = state.db.entries.length
              state.db.entries = []
              state.db.keys.clear()
              state.db.titleHistory.clear()
              state.db.sessionTitles.clear()
              queueSave(ws.path)
              debugLog('admin clear: ' + ws.path + ' removed=' + removed)
              sendJson(200, { ok: true, removed })
              return
            }
            if (path === ADMIN_PATH + '/api/project-toggle' && method === 'POST') {
              const body = await readJson()
              const ws = body && typeof body.projectId === 'string' ? wsById(body.projectId) : undefined
              const enabledNow = body && typeof body.enabled === 'boolean' ? body.enabled : undefined
              if (ws === undefined || enabledNow === undefined) { sendJson(400, { ok: false, reason: '缺少 projectId 或 enabled' }); return }
              await setProjectEnabled(ws.path, enabledNow)
              sendJson(200, { ok: true, enabled: enabledNow })
              return
            }
            sendJson(404, { ok: false, reason: 'not found: ' + path })
          } catch (e) {
            try {
              res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, reason: e instanceof Error ? e.message : String(e) }))
            } catch (e2) { /* ignore */ }
          }
        },
      })
      ctx.effect(() => disposeRoute)
      debugLog('admin route registered at ' + ADMIN_PATH)
    } else {
      debugLog('webServer not mounted, admin page unavailable')
    }

    // ── 客户端 JSON API:静态版客户端通道(替代动态版 harness.handle) ──
    if (webServer) {
      const disposeApi = webServer.register({
        kind: 'exact',
        path: ROUTE_PATH,
        handler: async (req, res) => {
          const send = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(body))
          }
          if ((req.method || 'GET') !== 'POST') { send(405, { ok: false, reason: 'method-not-allowed' }); return }
          let raw = ''
          try { for await (const chunk of req) raw += chunk } catch { send(400, { ok: false, reason: 'read-failed' }); return }
          let request
          try { request = JSON.parse(raw) } catch { send(400, { ok: false, reason: 'bad-json' }); return }
          const method = request && typeof request.method === 'string' ? request.method : ''
          const args = request && typeof request.args === 'object' && request.args !== null ? request.args : {}
          try { send(200, await dispatch(method, args)) } catch (error) { send(200, { ok: false, reason: error instanceof Error ? error.message : String(error) }) }
        },
      })
      ctx.effect(() => disposeApi)
      debugLog('client api route registered at ' + ROUTE_PATH)
    }
    async function dispatch(method, args) {
      switch (method) {
        case 'state': {
          const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined
          const agent = sessionId !== undefined && agents !== undefined ? agents.get(sessionId) : undefined
          const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
          const wpath = typeof cwd === 'string' ? workspaceFor(cwd) : undefined
          const ws = wpath !== undefined ? workspaces.find((w) => w.path === wpath) : undefined
          if (wpath !== undefined) await refreshProject(wpath)
          const resolved = ws ? ((await tableEnabled(ws.id, wpath)) ?? ((configCache.get(wpath) || {}).enabled) ?? DEFAULT_ENABLED) : (await readDefaultEnabled())
          let title = null
          if (ws && workspaceRegistry) {
            const rec = workspaceRegistry.get(ws.id)
            if (rec) title = rec.title
          }
          return { ok: true, workspaceId: ws ? ws.id : null, title, enabled: resolved, defaultEnabled: await readDefaultEnabled(), storage: table === null ? (openError || 'unavailable') : 'ok' }
        }
        case 'set-enabled': {
          const wsId = typeof args.workspaceId === 'string' && args.workspaceId !== '' ? args.workspaceId : undefined
          const enabledNow = typeof args.enabled === 'boolean' ? args.enabled : undefined
          if (enabledNow === undefined) return { ok: false, reason: 'bad args' }
          const ws = wsId !== undefined ? workspaces.find((w) => w.id === wsId) : undefined
          if (ws === undefined) return { ok: false, reason: 'workspace not found' }
          await setProjectEnabled(ws.path, enabledNow)
          return { ok: true, enabled: enabledNow }
        }
        case 'panel-state': {
          const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined
          const agent = sessionId !== undefined && agents !== undefined ? agents.get(sessionId) : undefined
          const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
          const wpath = typeof cwd === 'string' ? workspaceFor(cwd) : undefined
          if (wpath === undefined) return { ok: false, reason: 'no workspace' }
          await refreshProject(wpath)
          const ws = workspaces.find((w) => w.path === wpath)
          const enabled = ws ? ((await tableEnabled(ws.id, wpath)) ?? ((configCache.get(wpath) || {}).enabled) ?? DEFAULT_ENABLED) : DEFAULT_ENABLED
          const cfg = await readConfig(wpath)
          let count = 0
          try { const db = await loadDb(wpath); count = db.entries.length } catch { /* ignore */ }
          let dbBytes
          try {
            const info = await fs.stat(await fs.resolve(joinPath(wpath, DB_REL)))
            if (info && typeof info.size === 'number') dbBytes = info.size
          } catch { /* ignore */ }
          const st = stats.get(wpath) || {}
          let engine = '未知'
          try {
            const mst = ensureState(wpath)
            const f = mst.fts
            if (!f) engine = 'SQLite FTS5(待初始化)'
            else if (f.failed) engine = '旧版关键词打分(回退)'
            else if (f.db) engine = 'SQLite FTS5 BM25'
            else engine = 'SQLite FTS5(待初始化)'
          } catch { /* ignore */ }
          let title = null
          if (ws && workspaceRegistry) {
            const rec = workspaceRegistry.get(ws.id)
            if (rec) title = rec.title
          }
          return {
            ok: true, workspaceId: ws ? ws.id : null, title,
            enabled, purposeMode: cfg.purposeMode !== false,
            classifierMode: cfg.classifierMode === 'subagent' ? 'subagent' : 'inline',
            count, dbBytes,
            lastDecision: st.lastDecision || null, lastChannel: st.lastChannel || null,
            injections: st.injections || 0, engine,
            verdicts: (function () { const mst = ensureState(wpath); return (mst && mst.verdicts) ? mst.verdicts.slice(-8) : [] })(),
          }
        }
        case 'purpose-state': {
          const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined
          const agent = sessionId !== undefined && agents !== undefined ? agents.get(sessionId) : undefined
          const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
          const wpath = typeof cwd === 'string' ? workspaceFor(cwd) : undefined
          if (wpath === undefined) return { ok: false, reason: 'no workspace' }
          const cfg = await readConfig(wpath)
          return { ok: true, purposeMode: cfg.purposeMode !== false }
        }
        case 'set-purpose': {
          const wsId = typeof args.workspaceId === 'string' && args.workspaceId !== '' ? args.workspaceId : undefined
          const on = typeof args.enabled === 'boolean' ? args.enabled : undefined
          if (on === undefined) return { ok: false, reason: 'bad args' }
          const ws = wsId !== undefined ? workspaces.find((w) => w.id === wsId) : undefined
          if (ws === undefined) return { ok: false, reason: 'workspace not found' }
          const cfg = await readConfig(ws.path)
          await writeConfig(ws.path, { backfilled: cfg.backfilled, enabled: cfg.enabled, purposeMode: on })
          debugLog('purpose-mode ' + (on ? 'enabled' : 'disabled') + ' (ui) for ' + ws.path)
          return { ok: true, purposeMode: on }
        }
        case 'get-default':
          return { ok: true, enabled: await readDefaultEnabled(), storage: table === null ? (openError || 'unavailable') : 'ok' }
        case 'set-default': {
          const enabledNow = typeof args.enabled === 'boolean' ? args.enabled : undefined
          if (enabledNow === undefined) return { ok: false, reason: 'bad args' }
          await applySwitchOps([{ op: 'set', path: ['defaultEnabled'], value: enabledNow }])
          if (!enabledNow) {
            for (const w of workspaces) {
              const eff = await tableEnabled(w.id, w.path)
              if (eff !== true) cleanupClassifiersForProject(w.path).catch((e) => debugLog('classifier cleanup trigger failed: ' + (e && e.message)))
            }
          }
          return { ok: true, enabled: enabledNow }
        }
        case 'open-admin': {
          if (subprocess === undefined) return { ok: false, reason: 'subprocess 服务不可用' }
          const url = adminUrl()
          const cwd = workspaces.length > 0 ? workspaces[0].path : 'C:\\'
          subprocess.spawn({ argv: ['cmd.exe', '/c', 'start', '', url], cwd, stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }, graceMs: 2000 })
          debugLog('open-admin: ' + url)
          return { ok: true, url }
        }
        default:
          return { ok: false, reason: 'unknown method: ' + method }
      }
    }


    const memorySearchTool = {
      name: 'memory_search',
      description: '在本项目记忆库中按关键词直接搜索历史问答记录(用户提问、模型回答、发生时间、会话标题及标题变更历史)。关键词支持中英文词语/短语，命中即返回、按时间近到远排序。项目未开启记忆库时返回 enabled=false。',
      parameters: {
        type: 'object',
        properties: {
          keywords: { type: 'string', description: '搜索关键词，可以是词语、短语或句子片段' },
          limit: { type: 'integer', description: '返回的最大记录数，默认 20' },
        },
        required: ['keywords'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            enabled: { type: 'boolean' },
            project: { type: 'string' },
            count: { type: 'integer' },
            results: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  question: { type: 'string' },
                  answer: { type: 'string' },
                  time: { type: 'string' },
                  sessionTitle: { type: 'string' },
                  titleHistoryText: { type: 'string' },
                },
                required: ['question', 'answer', 'time'],
              },
            },
          },
          required: ['enabled', 'project', 'count', 'results'],
        },
        render(args, value) {
          const lines = []
          if (!value.enabled) {
            lines.push('当前项目未开启记忆数据库(enabled=false)。')
            lines.push('开启方式: 点击会话顶部「记忆库」开关，或在项目根目录 .dsh/memory-db/config.json 写入 {"enabled": true}。')
            return [{ type: 'text', text: lines.join('\n') }]
          }
          lines.push('记忆库检索结果(项目: ' + value.project + '，共 ' + value.count + ' 条):')
          value.results.forEach((r, i) => {
            lines.push('')
            lines.push('[' + (i + 1) + '] 时间: ' + r.time + (r.sessionTitle ? ' ｜ 会话: ' + r.sessionTitle : ''))
            if (r.titleHistoryText) lines.push('  ' + r.titleHistoryText)
            lines.push('问: ' + r.question)
            lines.push('答: ' + r.answer)
          })
          if (value.count === 0) lines.push('未找到相关记录，可尝试更换关键词。')
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const empty = { enabled: false, project: '', count: 0, results: [] }
        const agent = exec.agent
        if (!agent || !agent.session || !agent.session.header) return empty
        const wpath = workspaceFor(agent.session.header.cwd)
        if (!wpath) return empty
        if (!(await isEnabledFresh(wpath))) return { enabled: false, project: wpath, count: 0, results: [] }
        exec.signal.throwIfAborted()
        const state = ensureState(wpath)
        await loadDb(wpath)
        exec.signal.throwIfAborted()
        const kw = typeof args.keywords === 'string' ? args.keywords : ''
        const limit = clampInt(args.limit, 1, 50, 20)
        const kws = kw.split(/[,，;；、\s]+/).filter(Boolean).slice(0, 10)
        const hits = searchByKeywords(state.db.entries, kws, state, wpath)
        addSurfaced(agent.session.header.id, 'memory', hits.map((h) => h.question + '\n' + h.answer))
        return {
          enabled: true,
          project: wpath,
          count: hits.length,
          results: hits.map((h) => {
            const r = {
              question: String(h.question).slice(0, 4000),
              answer: String(h.answer).slice(0, 8000),
              time: iso(h.time),
            }
            if (h.sessionTitle) r.sessionTitle = h.sessionTitle
            const evo = titleEvolutionText(state.db, h.sessionId)
            if (evo) r.titleHistoryText = evo
            return r
          }),
        }
      },
    }
    ctx.tools.register(memorySearchTool)

    const memoryAdminTool = {
      name: 'memory_admin',
      description: '管理当前项目的记忆数据库开关: enable 开启、disable 关闭、status 查看状态、purpose-mode 开/关工况判定提示词(闲聊陪伴模式等,角色扮演项目可关闭)、classifier-mode 切换分类通道(inline/subagent)。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['enable', 'disable', 'status', 'purpose-mode', 'classifier-mode'], description: '操作: enable / disable / status / purpose-mode / classifier-mode' },
          enabled: { type: 'boolean', description: '仅 purpose-mode 使用: true=开启工况判定(默认), false=关闭(角色扮演等项目)' },
          mode: { type: 'string', enum: ['inline', 'subagent'], description: '仅 classifier-mode 使用: inline=内联调用(默认,无通知), subagent=常驻子代理(上下文累积、缓存友好,但判定结算会产生通知)' },
        },
        required: ['action'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string' },
            project: { type: 'string' },
            enabled: { type: 'boolean' },
            note: { type: 'string' },
          },
          required: ['action', 'project', 'enabled', 'note'],
        },
        render(args, value) {
          const lines = []
          lines.push('记忆库: ' + (value.enabled ? '已开启' : '已关闭'))
          lines.push('项目: ' + value.project)
          if (value.note) lines.push(value.note)
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const ALLOWED = ['enable', 'disable', 'status', 'purpose-mode', 'classifier-mode']
        const action = ALLOWED.indexOf(args.action) >= 0 ? args.action : 'status'
        const agent = exec.agent
        const noProject = { action, project: '', enabled: false, note: '无法确定当前项目(未找到所属工作区)' }
        if (!agent || !agent.session || !agent.session.header) return noProject
        const wpath = workspaceFor(agent.session.header.cwd)
        if (!wpath) return { action, project: String(agent.session.header.cwd), enabled: false, note: '当前目录不属于任何已注册工作区' }
        if (action === 'purpose-mode') {
          const on = args.enabled === true
          const cfg2 = await readConfig(wpath)
          await writeConfig(wpath, { backfilled: cfg2.backfilled, purposeMode: on, classifierMode: cfg2.classifierMode })
          debugLog('purpose-mode ' + (on ? 'enabled' : 'disabled') + ' for ' + wpath)
          return { action, project: wpath, enabled: on, note: '工况判定提示词已' + (on ? '开启' : '关闭') + '（本项目持久生效；不影响记忆收集与注入本身，仅不再注入【工况判定】/闲聊陪伴模式提示词）' }
        }
        if (action === 'classifier-mode') {
          const m = args.mode === 'subagent' ? 'subagent' : 'inline'
          const cfg2 = await readConfig(wpath)
          await writeConfig(wpath, { backfilled: cfg2.backfilled, purposeMode: cfg2.purposeMode, classifierMode: m })
          debugLog('classifier-mode ' + m + ' for ' + wpath)
          return {
            action, project: wpath, enabled: m === 'subagent',
            note: '分类通道已设为 ' + m + (m === 'subagent'
              ? '：常驻分类子代理。判定上下文天然累积、缓存友好；代价是每次判定结算会产生一条 runtime 通知，可能唤醒父会话跑一次额外回合。'
              : '：内联调用。无任何侧效应；输入按固定起点累积，前缀逐字节连续，同样命中 provider 前缀缓存。'),
          }
        }
        const cfg = await readConfig(wpath)
        if (action === 'status') {
          const resolved = (await isEnabledFresh(wpath))
          const budgets = await computeBudgets(agent, 'normal')
          const lightCap = Math.min(Math.round(budgets.window * SINGLE_RATIO), budgets.available)
          const st = stats.get(wpath) || {}
          const intentKeys = Object.keys(st.intents || {})
          const intentText = intentKeys.length > 0 ? intentKeys.map((k) => k + '=' + st.intents[k]).join(',') : '暂无'
          const budgetText = [
            '生效窗口 ' + budgets.window + '(' + budgets.windowSource + ')',
            '已用≈' + budgets.used + '(' + (budgets.usedSource === 'usage' ? '真实usage' : '日志估算') + ') 可用=' + budgets.available,
            '内容预算(历史+记忆)=' + budgets.contentCap + '(60%×窗口)',
            '标准注入上限=' + budgets.injectCap + '(20%∩可用)',
            '轻量注入上限=' + lightCap + '(5%∩可用)',
            '历史预算=' + budgets.historyCap + '(内容上限−注入量)',
            '分类通道: 模式=' + (cfg.classifierMode === 'subagent' ? 'subagent(项目配置)' : 'inline(项目配置/默认)') + ' B=' + (subagentApiMode() === 'none' ? 'unavailable' : (classifierProviderName || 'pending')) + ' A=' + (llm !== undefined ? 'ok' : 'unavailable') + ' 子代理=' + classifierChildIds.size + ' 最近判定=' + ((st.lastDecision) || '-'),
            '压缩: ' + (st.compactions || 0) + ' 次' + (st.lastCompactAt ? (' 最近 ' + new Date(st.lastCompactAt).toLocaleTimeString()) : '') + ' 历史预算=' + budgets.historyCap + '(内容上限−注入量)',
            '统计: 注入' + (st.injections || 0) + ' 去重' + (st.dedupeHits || 0) + ' 同会话过滤' + (st.sameSessionSkipped || 0) + ' 精筛留' + (st.rerankKept || 0) + '/见' + (st.rerankSeen || 0) + ' 精筛拦截' + (st.rerankDropped || 0) + ' 判定[' + intentText + '] 目的模式=' + (st.chatMode || '-') + ' 工况判定=' + (cfg.purposeMode === false ? '关' : '开'),
            '检索引擎: ' + (() => { try { const mst = ensureState(wpath); const f = mst.fts; if (!f) return 'SQLite FTS5(待首次检索初始化)'; if (f.failed) return '旧版关键词打分(FTS不可用,已回退)'; if (f.db) return 'SQLite FTS5 BM25+时间衰减(索引' + (mst.db ? mst.db.entries.length : 0) + '条)'; return 'SQLite FTS5(待初始化)' } catch { return '未知' } })(),
            '最近注入: ' + ((st.lastInjected) || '-'),
          ].join('; ')
          const source = await enabledSource(wpath)
          const note = (resolved
            ? '记忆库已开启，数据库文件: .dsh/memory-db/memory.json；开关实际来源: ' + source + '；管理网页: ' + adminUrl()
            : '记忆库未开启。开启: 点击会话顶部「记忆库」开关，或用本工具 enable。开关实际来源: ' + source + (cfg.exists ? '' : '；旧配置文件不存在')) + '；预算: ' + budgetText
          return {
            action,
            project: wpath,
            enabled: resolved,
            note,
          }
        }
        await setProjectEnabled(wpath, action === 'enable')
        return {
          action,
          project: wpath,
          enabled: action === 'enable',
          note: action === 'enable' ? '已开启：开始自动收集对话，并回填该项目历史会话' : '已关闭：停止收集。记忆数据保留在 .dsh/memory-db/memory.json',
        }
      },
    }
    ctx.tools.register(memoryAdminTool)



    // 闲聊陪伴模式提示词（purpose=chat 时注入,静态文本,随模式切换往返注入）
    const CHAT_MODE_TEXT = [
      '【对话模式 · 闲聊陪伴】本轮判定：用户当前目的是闲聊陪伴、情绪交流或思想实验，而非执行任务。请切换对话风格：',
      '- 回答轻松、自然、口语化，避免书面腔、清单体与汇报腔；',
      '- 情绪上与用户共情，立场上与用户站在一起，先接住情绪和想法，再谈对错；',
      '- 以倾听者、回应者的身份满足用户的情绪与思考需求，敢于给出明确的判断和立场，不和稀泥、不回避表态；',
      '- 对探讨、虚构、思想实验、架空世界观推演（如不同社会环境、政治、文化下想象族群的发展走向），不套用现实中的道德评价与法律条文去评判或阻止，不用"你不应该有这种想法"式的说教回应——思想的边界只由想象力决定；',
      '- 事实与虚构分开对待：当聊天内容涉及现实世界的事实（真实历史事件与人物、时事新闻、地理、科学结论等），必须确保信息准确，不确定或可能过时的信息要核实（可用搜索工具）或明确说明不确定，不得编造；而在架空世界、思想实验、未来畅想、"历史如果……会怎样"等虚构推演中，不适用现实事实校验，只需逻辑自洽、因果说得通即可；',
      '- 但自由止步于行动：若用户表达将现实实施伤害自身或他人、违法犯罪、赌博、药物滥用等明确意图时，停止配合推演，转为坚定而温和的干预角色，明确劝阻行动并建议寻求现实帮助；出现严重的抑郁、焦虑、自杀倾向时，以心理咨询师的角色引导用户向积极、正面的方向发展；',
      '- 除上述情形外，不需要道德提醒、价值评判与免责声明。',
      '- 本模式仅在用户处于闲聊、情绪交流或思想交流时适用；一旦用户发出任务、工作、操作类请求，本提示立即失效，恢复系统预设的严谨工作方式。',
    ].join('\n')
    // 任务模式恢复提示（chat→task 切换时注入一次,抵消闲聊提示的延续影响）
    const TASK_MODE_TEXT = [
      '【对话模式 · 任务工作】本轮判定：用户已回到执行任务状态。请立即恢复系统预设的严谨工作方式：',
      '- 精准、规范、以完成目标为先，按系统提示中的工作流与工具规范执行；',
      '- 此前闲聊陪伴模式的风格指引（口语化、立场站队、思想实验自由等）不再适用，仅当用户再次进入闲聊时才恢复。',
    ].join('\n')

    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (!decision || decision.kind === 'reject') return decision
      try {
        if (payload.step !== 1) return decision
        const agent = payload.agent
        const sid = agent && agent.session && agent.session.header ? agent.session.header.id : ''
        if (sid && classifierChildIds.has(sid)) return decision
        // 仅主会话:子代理会话不跑分类器、不注入记忆
        if (isSubagentSession(agent && agent.session)) return decision
        const query = userTextOf(payload.messages)
        if (!query) return decision
        const wpath = workspaceFor(agent.session.header.cwd)
        if (!wpath) return decision
        // 日志根目录跟随最近活跃会话的项目(定时器回调里拿不到 initiator,故在此更新)
        if (wpath !== debugRoot) debugRoot = wpath
        if (!(await isEnabledFresh(wpath))) return decision
        const cmode = await classifierModeFor(wpath)
        const verdict = await decideAndKeywords(agent, query, payload.signal, cmode, wpath)
        const curSt = stats.get(wpath) || {}
        const intents = Object.assign({}, curSt.intents)
        intents[verdict.intent] = (intents[verdict.intent] || 0) + 1
        bumpStats(wpath, {
          lastDecision: verdict.intent + (verdict.intent === 'shift' ? '/' + verdict.task : ''),
          lastChannel: verdict.channel,
          lastKeywords: verdict.keywords,
          intents,
        })
        debugLog('classifier: ' + verdict.intent + (verdict.intent === 'shift' ? '/' + verdict.task : '') + (verdict.purpose === 'chat' ? ' +chat' : '') + ' via ' + verdict.channel)
        // 判定对话流(面板气泡用):最近 N 轮 提问→判定
        {
          await loadVerdictsOnce(wpath)
          const vst = ensureState(wpath)
          const vs = vst.verdicts || (vst.verdicts = [])
          vs.push({
            at: Date.now(),
            q: String(query).slice(0, 80),
            intent: verdict.intent,
            purpose: verdict.purpose || 'task',
            channel: verdict.channel,
            keywords: (verdict.keywords || []).slice(0, 6),
            // 排查用:分类器实际收到的完整输入与原始输出(面板折叠展示)
            input: typeof verdict._input === 'string' ? verdict._input.slice(0, 8000) : '',
            raw: typeof verdict._raw === 'string' ? verdict._raw.slice(0, 2000) : '',
          })
          while (vs.length > 10) vs.shift()
          queueSaveVerdicts(wpath)
        }
        // 目的模式:按"历史里最后一条 mode 消息"判定当前生效模式,切换时注入对应提示(无状态,支持任意次往返)
        // 可按项目关闭(角色扮演等项目):purposeMode=false 时不注入任何工况/闲聊模式提示词
        const purposeOn = await purposeModeEnabled(wpath)
        const extraMsgs = []
        if (purposeOn) {
          let lastChat = false
          let hasMode = false
          for (const m of payload.messages) {
            if (m && m.source && m.source.kind === PLUGIN_KIND && m.source.form === 'mode') {
              hasMode = true
              const t = Array.isArray(m.content) && m.content[0] && typeof m.content[0].text === 'string' ? m.content[0].text : ''
              lastChat = t === CHAT_MODE_TEXT
            }
          }
          if (verdict.purpose === 'chat' && !lastChat) {
            extraMsgs.push({
              id: PLUGIN + '-mode-' + agent.id + '-' + (++msgCounter),
              role: 'user',
              content: [{ type: 'text', text: CHAT_MODE_TEXT }],
              source: { kind: PLUGIN_KIND, form: 'mode' },
            })
            bumpStats(wpath, { chatMode: 'injected' })
            debugLog('pre-step: chat-mode prompt injected for ' + agent.id)
          } else if (verdict.purpose === 'task' && hasMode && lastChat) {
            extraMsgs.push({
              id: PLUGIN + '-mode-' + agent.id + '-' + (++msgCounter),
              role: 'user',
              content: [{ type: 'text', text: TASK_MODE_TEXT }],
              source: { kind: PLUGIN_KIND, form: 'mode' },
            })
            bumpStats(wpath, { chatMode: 'restored' })
            debugLog('pre-step: task-mode prompt restored for ' + agent.id)
          } else if (verdict.purpose === 'chat') {
            bumpStats(wpath, { chatMode: 'present' })
          }
        }
        if (verdict.intent === 'continue') {
          if (extraMsgs.length === 0) return decision
          const messages0 = [...decision.messages]
          let idx0 = messages0.length - 1
          for (let i = messages0.length - 1; i >= 0; i--) {
            if (payload.messages.includes(messages0[i])) { idx0 = i; break }
          }
          messages0.splice(idx0 + 1, 0, ...extraMsgs)
          return { kind: 'enter', messages: messages0 }
        }
        const budgetMode = verdict.task === 'single' ? 'single' : 'normal'
        let budgets0 = await computeBudgets(agent, budgetMode)
        budgets0 = await ensureRoom(agent, wpath, budgets0, payload.signal)
        debugLog('inject budget: window=' + budgets0.window + '(' + budgets0.windowSource + ') used=' + budgets0.used + '(' + budgets0.usedSource + ') available=' + budgets0.available + ' injectCap=' + budgets0.injectCap)
        const inject = await buildInjection(agent, wpath, purposeOn ? verdict : Object.assign({}, verdict, { purpose: undefined }), query, payload.signal, budgets0)
        if (!inject || !inject.text) return decision
        const prevInj = lastInjectedText(agent)
        if (prevInj === inject.text) {
          const c3 = stats.get(wpath) || {}
          bumpStats(wpath, { dedupeHits: (c3.dedupeHits || 0) + 1 })
          debugLog('pre-step: dedupe reuse (no append) for ' + agent.id)
          return decision
        }
        const ctxMsg = {
          id: PLUGIN + '-' + agent.id + '-' + Date.now().toString(36) + '-' + (++msgCounter),
          role: 'user',
          content: [{ type: 'text', text: inject.text }],
          source: { kind: PLUGIN_KIND, form: 'recall' },
        }
        const already = decision.messages.some((m) => m && m.source && m.source.kind === PLUGIN_KIND && m.source.form !== 'mode')
        if (!already) extraMsgs.push(ctxMsg)
        if (extraMsgs.length === 0) return decision
        let idx = decision.messages.length - 1
        for (let i = decision.messages.length - 1; i >= 0; i--) {
          if (payload.messages.includes(decision.messages[i])) { idx = i; break }
        }
        const messages = [...decision.messages]
        messages.splice(idx + 1, 0, ...extraMsgs)
        const cur2 = stats.get(wpath) || {}
        bumpStats(wpath, {
          injections: (cur2.injections || 0) + 1,
          lastMode: inject.mode,
          lastInjected: inject.mode + ' ' + (inject.count || 0) + '条/' + inject.text.length + '字符',
        })
        debugLog('pre-step: injected memory context for ' + agent.id)
        return { kind: 'enter', messages }
      } catch (e) {
        debugLog('pre-step injection failed: ' + (e && e.message))
        return decision
      }
    })

    ctx.on('session/event', (session, event) => {
      try {
        const header = session && session.header
        if (!header || !event || !event.data) return
        if (classifierChildIds.has(header.id)) return
        // 仅主会话:子代理会话的问答不入库
        if (isSubagentSession(session)) return
        const wpath = workspaceFor(header.cwd)
        if (!wpath || !enabled.get(wpath)) return
        if (wpath !== debugRoot) debugRoot = wpath
        if (event.type === 'session/title') {
          handleTitleEvent(wpath, header.id, event).catch((e) => debugLog('title event failed: ' + (e && e.message)))
          return
        }
        if (event.type === 'turn/start') {
          pendingTurns.set(header.id, { turn: event.data.turn, question: '', answer: '', time: 0, noticeSeen: false })
          loadDb(wpath).catch(() => {})
          return
        }
        if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return
        const pending = pendingTurns.get(header.id)
        if (!pending) return
        // 后台子代理完成通知(runtime 生成,user-role):它触发的主 agent 回复不是对用户问题的回答,
        // 若让它覆盖本回合答案,会造成"问题与答案错配、真实答案丢失"
        const NOTICE_RE = /Background subagent [0-9a-fA-F-]{6,} (finished|was stopped|ran out of room|declined|failed)/
        if (event.type === 'user/message') {
          const m = event.data
          const evTurn = event.data && typeof event.data.turn === 'number' ? event.data.turn : undefined
          const txt = m ? textOf(m.content) : ''
          const turnOk = evTurn === undefined || evTurn === pending.turn
          if (turnOk && txt && NOTICE_RE.test(txt)) {
            pending.noticeSeen = true
            debugLog('collect: subagent notice seen (turn ' + pending.turn + ') ; later assistants will not override an existing answer')
          } else if (turnOk && m && m.source && m.source.kind === 'user' && txt) {
            pending.question = pending.question ? pending.question + '\n' + txt : txt
          }
        } else if (event.type === 'assistant/message') {
          const m = event.data.message
          const evTurn = event.data && typeof event.data.turn === 'number' ? event.data.turn : undefined
          const turnOk = evTurn === undefined || evTurn === pending.turn
          if (m && m.source && m.source.kind === 'model' && turnOk) {
            const t = textOf(m.content)
            if (t) {
              // 通知之后的回复不再覆盖已有答案(答案已存在时);仅当尚无答案才接受(避免真丢答案)
              if (!pending.noticeSeen || !pending.answer) {
                pending.answer = t
                pending.time = event.time
              } else {
                debugLog('collect skip: assistant after subagent notice (turn ' + pending.turn + ')')
              }
            }
          } else if (m && m.source && m.source.kind === 'model' && evTurn !== undefined) {
            debugLog('collect skip: assistant of turn ' + evTurn + ' while pending turn ' + pending.turn)
          }
        } else if (event.type === 'turn/end' && event.data.turn === pending.turn) {
          const q = (pending.question || '').trim()
          const a = (pending.answer || '').trim()
          let titleNow
          const db = ensureState(wpath).db
          if (db) {
            const st = db.sessionTitles.get(header.id)
            if (st) titleNow = st.title
          }
          if (titleNow === undefined && sessionTitle !== undefined && session !== undefined) {
            const snap = sessionTitle.get(session)
            if (snap) titleNow = snap.title
          }
          const ok = !!(q && a && pending.time) && recordPair(wpath, header.id, pending.turn, q, a, pending.time, titleNow)
          if (ok) debugLog('collected pair: ' + header.id + ' turn=' + pending.turn)
          pendingTurns.delete(header.id)
        }
      } catch (e) {
        debugLog('collect failed: ' + (e && e.message))
      }
    })

    ctx.on('tools/result', (exec, result) => {
      try {
        const name = exec && exec.name
        if (!name || !(name === 'web_search' || name === 'web_fetch' || name.startsWith('web_'))) return
        const agent = exec.agent
        if (!agent || !agent.session || !agent.session.header) return
        if (isSubagentSession(agent.session)) return
        const frags = textOf(result && result.content)
        if (frags) addSurfaced(agent.session.header.id, 'web', frags)
      } catch (e) {
        debugLog('web fragment tracking failed: ' + (e && e.message))
      }
    })

    if (systemPrompt) {
      systemPrompt.section({
        name: 'memory-db:workflow',
        order: 150,
        text: (context) => {
          try {
            const agent = context && context.agent
            if (!agent || !agent.session || !agent.session.header) return ''
            const csid = agent && agent.session && agent.session.header ? agent.session.header.id : ''
            if (csid && classifierChildIds.has(csid)) return ''
            // 仅主会话:子代理不注入记忆库工作流提示段
            if (isSubagentSession(agent.session)) return ''
            const wpath = workspaceFor(agent.session.header.cwd)
            if (!wpath || !enabled.get(wpath)) return ''
            return [
              '## 项目记忆库工作流',
              '当前项目已开启「记忆数据库」功能。处理用户的每个任务时遵循以下工作流：',
              '1. 接到用户任务；',
              '2. 每个用户回合开始时，系统会自动检索记忆库并注入一条「历史记忆参考」消息，请优先阅读；如需更深入的检索，使用 memory_search 工具按关键词模糊搜索；',
              '3. 阅读检索到的历史问答对及其发生时间、会话标题与标题变更历史；',
              '4. 以历史记忆为背景参考，判断用户意图，结合记忆内容回答用户的问题。',
              '要求：',
              '- 记忆与当前问题无关或不足时，正常回答即可，不要虚构记忆；',
              '- 不要将记忆检索的中间过程写入最终答案。',
              '- 记忆库管理网页: ' + adminUrl(),
            ].join('\n')
          } catch (e) {
            return ''
          }
        },
      })
    }

    await refreshProjects()
    await migrateLegacySettings().catch((e) => debugLog('migrate trigger failed: ' + (e && e.message)))
    for (const w of workspaces) { await deprecateLegacyConfigField(w.path).catch(() => {}) }
    try {
      const initiator = agents && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined
      debugLog('apply: initiator=' + (initiator ? initiator.id : 'none'))
      if (initiator && initiator.session && initiator.session.header && initiator.session.header.cwd) {
        const wpath = workspaceFor(initiator.session.header.cwd)
        if (wpath) {
          const ws = workspaces.find((w) => w.path === wpath)
          const cfg = await readConfig(wpath)
          const decided = ws ? tableEnabled(ws.id) : undefined
          if (decided === undefined && !cfg.exists) {
            await setProjectEnabled(wpath, true)
            debugLog('auto-enabled for project ' + wpath)
          } else if (decided === undefined && cfg.exists && !cfg.enabled) {
            debugLog('project ' + wpath + ' has legacy config enabled=false, left untouched')
          }
        }
      }
    } catch (e) {
      debugLog('auto-enable failed: ' + (e && e.message))
    }
    await refreshProjects()
    for (const w of workspaces) {
      if (enabled.get(w.path) === true) await loadDb(w.path).catch(() => {})
    }
    primeLiveSessions()
    ctx.interval(() => {
      refreshProjects().catch((e) => debugLog('interval refresh failed: ' + (e && e.message)))
    }, REFRESH_MS)
    debugLog('plugin active. storage=' + (table === null ? (openError || 'unavailable') : 'memory_db ok') + ' web=' + (webServer !== undefined ? ADMIN_PATH : 'unavailable'))
  }
}

export default MemoryDbService

// 提取 pre-step 消息中真实用户的提问
function userTextOf(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return ''
  const parts = []
  for (const m of messages) {
    if (m && m.source && m.source.kind === 'user') {
      const t = textOf2(m.content)
      if (t) parts.push(t)
    }
  }
  return parts.join('\n')
}
function textOf2(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const b of content) {
    if (b && b.type === 'text' && typeof b.text === 'string' && b.text) parts.push(b.text)
  }
  return parts.join('\n').trim()
}
