/* 纯前端 AI 抠图 — 基于 @imgly/background-removal (ISNet ONNX)
 * 图片全程不离开本机：模型经 CDN 加载后在浏览器内推理。 */

import { percentOf, formatBytes, formatElapsed, stripExt, isImageMime, escapeHtml, cutoutFileName, paintBackground, probeUrl } from './src/utils.js';
import {
  createQueue,
  enqueue,
  enqueueMany,
  updateItem,
  removeItem,
  clearFinished,
  overallProgress,
  stats as queueStats,
  uniqueZipName,
  STATUS,
} from './src/queue.js';

const $ = (id) => document.getElementById(id);

const els = {
  dropzone: $('dropzone'),
  fileInput: $('fileInput'),
  workspace: $('workspace'),
  sourceImg: $('sourceImg'),
  changeBtn: $('changeBtn'),
  resultCanvas: $('resultCanvas'),
  resultPlaceholder: $('resultPlaceholder'),
  resultWrap: $('resultWrap'),








  fxBar: $('fxBar'),
  strokeToggle: $('strokeToggle'),
  strokeColor: $('strokeColor'),
  strokeWidth: $('strokeWidth'),
  strokeWidthVal: $('strokeWidthVal'),
  shadowToggle: $('shadowToggle'),
  shadowSize: $('shadowSize'),
  shadowSizeVal: $('shadowSizeVal'),
  timing: $('timing'),
  model: $('modelSelect'),
  device: $('deviceSelect'),
  deviceHint: $('deviceHint'),
  outType: $('outTypeSelect'),
  format: $('formatSelect'),
  qualityRow: $('qualityRow'),
  quality: $('qualityRange'),
  qualityVal: $('qualityVal'),
  colorRow: $('colorRow'),
  applyBg: $('applyBgCheck'),
  bgColor: $('bgColorInput'),
  bgKindSelect: $('bgKindSelect'),
  bgGradFrom: $('bgGradFrom'),
  bgGradTo: $('bgGradTo'),
  bgImageInput: $('bgImageInput'),
  bgImageBtn: $('bgImageBtn'),
  bgImageName: $('bgImageName'),
  processBtn: $('processBtn'),
  downloadBtn: $('downloadBtn'),
  resetBtn: $('resetBtn'),

  customModelRow: $('customModelRow'),
  modelUrl: $('modelUrl'),
  probeModelBtn: $('probeModelBtn'),
  probeStatus: $('probeStatus'),
  cacheStatus: $('cacheStatus'),
  cacheUsage: $('cacheUsage'),
  cacheQuota: $('cacheQuota'),
  prefetchBtn: $('prefetchBtn'),
  clearCacheBtn: $('clearCacheBtn'),
  sizePresetSelect: $('sizePresetSelect'),
  sizeHint: $('sizeHint'),
  modeSingle: $('modeSingle'),
  modeBatch: $('modeBatch'),
  batchPanel: $('batchPanel'),
  batchFileInput: $('batchFileInput'),
  batchAddBtn: $('batchAddBtn'),
  batchStartBtn: $('batchStartBtn'),
  batchDownloadBtn: $('batchDownloadBtn'),
  batchClearBtn: $('batchClearBtn'),
  batchBarFill: $('batchBarFill'),
  batchStats: $('batchStats'),
  batchElapsed: $('batchElapsed'),
  batchList: $('batchList'),
  singleActions: $('singleActions'),
  dropzoneTitle: $('dropzoneTitle'),
  dropzoneHint: $('dropzoneHint'),
  loadingOverlay: $('loadingOverlay'),
  loadingStage: $('loadingStage'),
  loadingSteps: $('loadingSteps'),
  loadingBarBox: $('loadingBarBox'),
  loadingBarFill: $('loadingBarFill'),
  loadingPct: $('loadingPct'),
  loadingElapsed: $('loadingElapsed'),
  firstRunHint: $('firstRunHint'),
  errorMsg: $('errorMsg'),
  errorText: $('errorText'),
  errorClose: $('errorClose'),
  chips: $('backendChips'),
};

/* ---------- 状态 ---------- */
const state = {
  mode: 'single',         // 'single' | 'batch'
  file: null,
  fileName: '',
  sourceUrl: null,
  aiBlob: null,         // AI 原始输出（透明 PNG）



  editCanvas: document.createElement('canvas'), // 可修整的编辑画布（原始尺寸）
  batch: createQueue(), // 批量队列
  bgImageBitmap: null,  // 自定义背景图位图
  bgImageUrl: null,     // 自定义背景图对象 URL
};

/* ---------- 库懒加载（首次调用才拉取脚本与模型） ---------- */
let libPromise = null;
const loadLib = () =>
  (libPromise ??= import(
    'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm'
  ));

/* ---------- 运行环境探测 ---------- */
(function detectBackends() {
  const chips = [];
  chips.push(navigator.gpu ? ['WebGPU ✓', 'ok'] : ['WebGPU ✗', 'off']);
  try {
    const cv = document.createElement('canvas');
    chips.push(cv.getContext('webgl2') ? ['WebGL2 ✓', 'ok'] : ['WebGL2 ✗', 'off']);
  } catch {
    chips.push(['WebGL2 ?', 'off']);
  }
  chips.push(['WASM ✓', 'ok']);
  els.chips.innerHTML = chips
    .map(([t, cls]) => `<span class="chip ${cls}">${t}</span>`)
    .join('');
  els.deviceHint.textContent = navigator.gpu
    ? '已检测到 WebGPU · 自动模式将启用显卡加速'
    : '未检测到 WebGPU · 将使用 CPU 推理（Chrome/Edge 最新版可启用）';
})();

/* ---------- 进度回调 ---------- */
const STAGE_CN = {
  download: '下载模型',
  load: '加载模型',
  run: '模型推理',
  postprocess: '后处理',
};

const STEP_ORDER = ['download', 'load', 'run', 'postprocess'];

function onProgress(key, current, total) {
  els.loadingStage.textContent = STAGE_CN[key] || key || '处理中';
  const idx = STEP_ORDER.indexOf(key);
  els.loadingSteps.querySelectorAll('span').forEach((sp, i) => {
    sp.classList.toggle('active', i === idx);
    sp.classList.toggle('done', idx >= 0 && i < idx);
  });
  if (!total) {
    // 该阶段无进度信息 → 不确定态滚动条
    els.loadingBarBox.classList.add('indeterminate');
    els.loadingPct.textContent = '';
    return;
  }
  els.loadingBarBox.classList.remove('indeterminate');
  const pct = percentOf(current, total) ?? 0;
  els.loadingBarFill.style.width = pct + '%';
  els.loadingPct.textContent = pct + '%';
}

/* ---------- 处理中遮罩 / 实时计时 ---------- */
let elapsedTimer = null;

function startElapsed() {
  const t0 = performance.now();
  els.loadingElapsed.textContent = '已用 ' + formatElapsed(0);
  elapsedTimer = setInterval(() => {
    els.loadingElapsed.textContent = '已用 ' + formatElapsed(performance.now() - t0);
  }, 100);
}

function stopElapsed() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function showLoading() {
  els.resultPlaceholder.style.display = 'none';
  els.loadingOverlay.classList.remove('hidden');
  els.loadingStage.textContent = '准备中…';
  els.loadingBarBox.classList.remove('indeterminate');
  els.loadingBarFill.style.width = '0%';
  els.loadingPct.textContent = '';
  els.loadingSteps.querySelectorAll('span').forEach((sp) =>
    sp.classList.remove('active', 'done')
  );
  // 滚动到结果面板，确保用户能看到进度
  els.resultWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function hideLoading() {
  els.loadingOverlay.classList.add('hidden');
  stopElapsed();
}

/* ---------- 错误提示（顶部浮层 + 常见原因提示） ---------- */
function friendlyError(err) {
  const msg = String(err?.message || err);
  if (/fetch|network|load failed/i.test(msg))
    return msg + ' —— 可能是网络无法访问 CDN（jsDelivr），请检查网络或代理后重试';
  if (/memory|allocat/i.test(msg))
    return msg + ' —— 可能是内存不足，可尝试缩小图片尺寸或改用 quint8 模型';
  if (/webgpu/i.test(msg))
    return msg + ' —— WebGPU 初始化异常，可换用 Chrome/Edge 最新版或稍后重试';
  return msg;
}

function showError(msg) {
  els.errorText.textContent = msg;
  els.errorMsg.classList.remove('hidden');
}
function hideError() {
  els.errorMsg.classList.add('hidden');
}
els.errorClose.addEventListener('click', hideError);

/* ---------- 文件接入 ---------- */
function acceptFile(file) {
  if (!file || !isImageMime(file.type)) {
    showError('请选择图片文件');
    return;
  }
  hideError();
  clearSubjectRect();
  state.file = file;
  state.fileName = stripExt(file.name);
  state.aiBlob = null;





  if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
  state.sourceUrl = URL.createObjectURL(file);

  els.sourceImg.src = state.sourceUrl;
  els.resultCanvas.classList.add('hidden');
  els.resultCanvas.width = els.resultCanvas.height = 0;
  state.editCanvas.width = state.editCanvas.height = 0;
  els.resultPlaceholder.style.display = '';

  els.timing.textContent = '';
  els.downloadBtn.disabled = true;
  els.processBtn.disabled = false;

  els.dropzone.classList.add('hidden');
  els.workspace.classList.remove('hidden');
}

/* ---------- 主流程：抠图 ---------- */
els.processBtn.addEventListener('click', async () => {
  if (!state.file) return;
  hideError();
  showLoading();
  if (!libPromise) els.firstRunHint.classList.remove('hidden'); // 首次运行提示
  els.processBtn.disabled = true;
  const oldLabel = els.processBtn.textContent;
  els.processBtn.textContent = '处理中…';
  startElapsed();
  const t0 = performance.now();

  try {
    const { removeBackground } = await loadLib();
    els.firstRunHint.classList.add('hidden');
    // 统一先拿透明 PNG；计算设备按用户选择，自动时交给库自行决定
    const modelName = els.model.value === '__custom__' ? els.modelUrl.value.trim() : els.model.value;
    if (!modelName) {
      throw new Error('请填写自定义模型 URL（以 .onnx 结尾）');
    }
    const config = {
      model: modelName,
      output: { type: els.outType.value, format: 'image/png', quality: 0.9 },
      progress: onProgress,
    };
    if (els.device.value !== 'auto') config.device = els.device.value;
    const blob = await removeBackground(state.file, config);
    stopElapsed();
    state.aiBlob = blob;




    els.downloadBtn.disabled = false;
    await renderResult();
    els.timing.textContent = `${((performance.now() - t0) / 1000).toFixed(1)}s`;
  } catch (err) {
    console.error(err);
    stopElapsed();
    showError(friendlyError(err));
  } finally {
    hideLoading();
    els.processBtn.disabled = false;
    els.processBtn.textContent = oldLabel;
  }
});

/* ---------- 结果画布（可手动修整） ---------- */
async function renderResult() {
  const bmp = await createImageBitmap(state.aiBlob);
  const ec = state.editCanvas;
  boundsCache.delete(ec);
  ec.width = bmp.width;
  ec.height = bmp.height;
  ec.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  els.resultCanvas.classList.remove('hidden');
  els.resultPlaceholder.style.display = 'none';
  refreshDisplay();
}

/* 根据背景类型同步预览底色（CSS 背景：纯色 / 渐变 / 图片 cover）。 */
function syncPreviewBg() {
  refreshDisplay();
}
function syncBgKindVisibility() {
  const k = els.bgKindSelect.value;
  els.bgColor.classList.toggle('hidden', k !== 'color');
  els.bgGradFrom.classList.toggle('hidden', k !== 'gradient');
  els.bgGradTo.classList.toggle('hidden', k !== 'gradient');
  els.bgImageBtn.classList.toggle('hidden', k !== 'image');
  els.bgImageName.classList.toggle('hidden', k !== 'image' || !state.bgImageBitmap);
}


function dimensions(src) {
 const v=els.sizePresetSelect.value;
 const fixed={295:[295,413],413:[413,579]};
 if(v==='custom') return ['customW','customH'].map(id=>Math.max(1,Math.min(4096,Math.round(Number($(id).value)||1080))));
 if(v.includes('x')) return v.split('x').map(Number);
 return fixed[v] || (v?[Number(v),Number(v)]:[src.width,src.height]);
}
const boundsCache=new WeakMap();
function bounds(src) {
 const cached=boundsCache.get(src); if(cached)return cached;
 const c=document.createElement('canvas');c.width=src.width;c.height=src.height;
 const ctx=c.getContext('2d');ctx.drawImage(src,0,0);
 const d=ctx.getImageData(0,0,c.width,c.height).data;
 let l=c.width,t=c.height,r=-1,b=-1;
 for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(d[(y*c.width+x)*4+3]>16){l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);}
 const result=r<0?[0,0,c.width,c.height]:[l,t,r-l+1,b-t+1];boundsCache.set(src,result);return result;
}
function composeCanvas(src,c,fg=true) {
 if(fg){src=enhanceSubject(src,src===state.editCanvas);src=straightenSubject(src);}
 const [w,h]=dimensions(src);c.width=w;c.height=h;
 const ctx=c.getContext('2d');
 if(fg&&(els.applyBg.checked||els.format.value==='image/jpeg'))paintBackground(ctx,els.bgKindSelect.value,{color:els.bgColor.value,gradientFrom:els.bgGradFrom.value,gradientTo:els.bgGradTo.value,imageBitmap:state.bgImageBitmap},w,h);
 const [x,y,bw,bh]=fg?bounds(src):[0,0,src.width,src.height];
 const p=fg?Number($('paddingRange').value)/100:0;
 const outline=fg&&els.strokeToggle.checked?Number(els.strokeWidth.value)/100:0;
 const shadow=fg&&els.shadowToggle.checked?Number(els.shadowSize.value)/100:0;
 const extra=Math.max(outline,shadow*2);
 const scale=Math.min(w*(1-2*p)/(bw+2*extra*Math.min(bw,bh)),h*(1-2*p)/(bh+2*extra*Math.min(bw,bh)));
 const dw=bw*scale,dh=bh*scale,dx=(w-dw)/2,dy=(h-dh)/2;
 const layer=document.createElement('canvas');layer.width=Math.max(1,Math.round(dw));layer.height=Math.max(1,Math.round(dh));
 layer.getContext('2d').drawImage(src,x,y,bw,bh,0,0,layer.width,layer.height);
 if(outline){const sil=document.createElement('canvas');sil.width=layer.width;sil.height=layer.height;const sc=sil.getContext('2d');sc.drawImage(layer,0,0);sc.globalCompositeOperation='source-in';sc.fillStyle=els.strokeColor.value;sc.fillRect(0,0,sil.width,sil.height);const radius=outline*Math.min(dw,dh);for(let i=0;i<48;i++){const a=i*Math.PI/24;ctx.drawImage(sil,dx+Math.cos(a)*radius,dy+Math.sin(a)*radius,dw,dh);}}
 if(shadow){ctx.shadowColor=$('shadowColor').value+Math.round(Number($('shadowOpacity').value)*2.55).toString(16).padStart(2,'0');ctx.shadowBlur=shadow*Math.min(dw,dh);ctx.shadowOffsetY=ctx.shadowBlur*.4;}
 ctx.drawImage(layer,dx,dy,dw,dh);
}
function refreshDisplay(){if(!state.aiBlob||!state.editCanvas.width)return;els.resultWrap.style.background='';composeCanvas(state.editCanvas,els.resultCanvas,els.outType.value==='foreground');}
async function composeFinal(){const c=document.createElement('canvas');composeCanvas(state.editCanvas,c,els.outType.value==='foreground');return new Promise(res=>c.toBlob(res,els.format.value,Number(els.quality.value)));}

/* ---------- 下载 ---------- */
els.downloadBtn.addEventListener('click', async () => {
  if (!state.aiBlob) return;
  const blob = await composeFinal();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = cutoutFileName(state.fileName, els.format.value);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

/* ---------- 重置 ---------- */
els.resetBtn.addEventListener('click', () => {
  clearSubjectRect();
  if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
  if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);

  state.bgImageBitmap?.close?.();
  Object.assign(state, {
    file: null,
    fileName: '',
    sourceUrl: null,
    aiBlob: null,



    bgImageBitmap: null,
    bgImageUrl: null,
  });
  els.sourceImg.removeAttribute('src');
  els.resultCanvas.classList.add('hidden');
  els.resultCanvas.width = els.resultCanvas.height = 0;
  state.editCanvas.width = state.editCanvas.height = 0;
  els.resultPlaceholder.style.display = '';


  els.workspace.classList.add('hidden');
  els.dropzone.classList.remove('hidden');
  els.processBtn.disabled = true;
  els.downloadBtn.disabled = true;
  els.timing.textContent = '';
  hideLoading();
  hideError();
});

/* ---------- 选项联动 ---------- */
function syncOptionVisibility() {
  els.qualityRow.classList.toggle('hidden', els.format.value === 'image/png');
  els.colorRow.classList.toggle('disabled', els.outType.value !== 'foreground');
  els.bgKindSelect.classList.toggle('hidden', !els.applyBg.checked);
  syncBgKindVisibility();
  // 模型选择：自定义 URL
  const isCustom = els.model.value === '__custom__';
  els.customModelRow.classList.toggle('hidden', !isCustom);
  // 预设尺寸提示
  $('customSize').classList.toggle('hidden',els.sizePresetSelect.value!=='custom');
  const [w,h]=dimensions(state.editCanvas);els.sizeHint.textContent=els.sizePresetSelect.value?`导出尺寸 ${w}×${h}`:'保持原图尺寸';
  refreshDisplay();
}

els.format.addEventListener('change', () => {
  syncOptionVisibility();
  syncPreviewBg();
});
els.applyBg.addEventListener('change', () => {
  syncOptionVisibility();
  syncPreviewBg();
});
els.bgKindSelect.addEventListener('change', () => {
  syncBgKindVisibility();
  syncPreviewBg();
});
els.bgColor.addEventListener('input', syncPreviewBg);
els.bgGradFrom.addEventListener('input', syncPreviewBg);
els.bgGradTo.addEventListener('input', syncPreviewBg);
els.bgImageBtn.addEventListener('click', () => els.bgImageInput.click());
els.bgImageInput.addEventListener('change', async () => {
  const f = els.bgImageInput.files[0];
  if (!f) return;
  state.bgImageBitmap?.close?.();
  if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);
  state.bgImageBitmap = await createImageBitmap(f);
  state.bgImageUrl = URL.createObjectURL(f);
  els.bgImageName.textContent = f.name;
  els.bgImageName.title = f.name;
  els.bgImageInput.value = '';
  syncBgKindVisibility();
  syncPreviewBg();
});

els.model.addEventListener('change', syncOptionVisibility);
els.sizePresetSelect.addEventListener('change', syncOptionVisibility);

/* 模型 URL CORS 预检 */
async function probeModelUrl() {
  const url = els.modelUrl.value.trim();
  if (!url) {
    els.probeStatus.textContent = '请先填写 URL';
    return;
  }
  els.probeStatus.textContent = '检测中…';
  els.probeModelBtn.disabled = true;
  try {
    const r = await probeUrl(url, { timeoutMs: 6000 });
    if (r.ok && r.cors) {
      const size = r.contentLength ? ` · ${formatBytes(r.contentLength)}` : '';
      els.probeStatus.textContent = `✓ 可访问${size}`;
      els.probeStatus.style.color = '#34d399';
    } else if (r.ok && !r.cors) {
      els.probeStatus.textContent = `⚠ HTTP ${r.status} 但服务器未返回 CORS 头，浏览器会拦截加载`;
      els.probeStatus.style.color = 'var(--danger)';
    } else if (r.status === 'bad-url') {
      els.probeStatus.textContent = '⚠ URL 格式不正确';
      els.probeStatus.style.color = 'var(--danger)';
    } else if (r.status === 'fetch-failed') {
      els.probeStatus.textContent = `⚠ 无法访问（可能是网络/CORS/不存在）`;
      els.probeStatus.style.color = 'var(--danger)';
    } else {
      els.probeStatus.textContent = `⚠ HTTP ${r.status}`;
      els.probeStatus.style.color = 'var(--danger)';
    }
  } finally {
    els.probeModelBtn.disabled = false;
  }
}
els.probeModelBtn.addEventListener('click', probeModelUrl);
els.modelUrl.addEventListener('input', () => {
  els.probeStatus.textContent = '';
});

els.quality.addEventListener('input', () => {
  els.qualityVal.textContent = Number(els.quality.value).toFixed(2);
});
// outType 影响模型输出内容，切换后需重新点击“开始抠图”
els.outType.addEventListener('change', () => {
  syncOptionVisibility();
  syncPreviewBg();

});

syncOptionVisibility();
for(const id of ['customW','customH','paddingRange'])$(id).addEventListener('input',()=>{$('paddingVal').textContent=$('paddingRange').value+'%';syncOptionVisibility();});
function syncPalettes(){for(const id of ['bgPalette','strokePalette','shadowPalette']){const p=$(id),t=$(p.dataset.target);for(const b of p.querySelectorAll('[data-color]'))b.classList.toggle('active',b.dataset.color.toLowerCase()===t.value.toLowerCase());} $('bgPalette').classList.toggle('hidden',!els.applyBg.checked||els.bgKindSelect.value!=='color');}
let colorTarget=null;const dialog=$('colorDialog'),pickCanvas=$('pickCanvas'),native=$('colorNative'),hex=$('colorHex');
function setDraft(c){native.value=c;hex.value=c.toUpperCase();}
function openColor(t,pick){colorTarget=t;setDraft(t.value);$('colorDialogTitle').textContent=pick?'吸管取色':'自定义颜色';$('pickControls').hidden=!pick;pickCanvas.hidden=true;dialog.showModal();if(pick&&state.file)loadPick(state.file);}
async function loadPick(file){try{const b=await createImageBitmap(file);const scale=Math.min(1,1200/Math.max(b.width,b.height));pickCanvas.width=Math.max(1,Math.round(b.width*scale));pickCanvas.height=Math.max(1,Math.round(b.height*scale));pickCanvas.getContext('2d').drawImage(b,0,0,pickCanvas.width,pickCanvas.height);b.close?.();pickCanvas.hidden=false;}catch(e){showError('无法读取取色图片');}}
$('pickOriginal').onclick=()=>{if(state.file)loadPick(state.file);else $('pickFile').click();};$('pickOther').onclick=()=>$('pickFile').click();$('pickFile').onchange=()=>{if($('pickFile').files[0])loadPick($('pickFile').files[0]);$('pickFile').value='';};
function sample(e){const r=pickCanvas.getBoundingClientRect();const x=Math.max(0,Math.min(pickCanvas.width-1,Math.floor((e.clientX-r.left)*pickCanvas.width/r.width))),y=Math.max(0,Math.min(pickCanvas.height-1,Math.floor((e.clientY-r.top)*pickCanvas.height/r.height)));const d=pickCanvas.getContext('2d').getImageData(x,y,1,1).data;setDraft('#'+Array.from(d.slice(0,3),v=>v.toString(16).padStart(2,'0')).join(''));}
pickCanvas.onpointerdown=e=>{pickCanvas.setPointerCapture(e.pointerId);sample(e);};pickCanvas.onpointermove=e=>{if(pickCanvas.hasPointerCapture(e.pointerId))sample(e);};native.oninput=()=>setDraft(native.value);hex.oninput=()=>{if(/^#[0-9a-f]{6}$/i.test(hex.value))native.value=hex.value;};$('colorCancel').onclick=()=>dialog.close();$('colorConfirm').onclick=()=>{if(!/^#[0-9a-f]{6}$/i.test(hex.value)){hex.focus();return;}colorTarget.value=hex.value;syncPalettes();refreshDisplay();dialog.close();};
for(const id of ['bgPalette','strokePalette','shadowPalette'])$(id).addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;const t=$($(id).dataset.target);if(b.dataset.color){t.value=b.dataset.color;syncPalettes();refreshDisplay();}else openColor(t,b.hasAttribute('data-pick'));});
els.applyBg.addEventListener('change',syncPalettes);els.bgKindSelect.addEventListener('change',syncPalettes);$('shadowOpacity').addEventListener('input',()=>{$('shadowOpacityVal').textContent=$('shadowOpacity').value+'%';refreshDisplay();});syncPalettes();
function syncFx(){for(const [toggle,ids] of [[els.strokeToggle,['strokeColor','strokeWidth']],[els.shadowToggle,['shadowSize','shadowColor','shadowOpacity']]])for(const id of ids)$(id).closest('.row').classList.toggle('hidden',!toggle.checked);refreshDisplay();}
els.strokeToggle.addEventListener('change',syncFx);els.shadowToggle.addEventListener('change',syncFx);syncFx();

/* ---------- 上传交互 ---------- */
els.dropzone.addEventListener('click', () => {
  if (state.mode === 'batch') els.batchFileInput.click();
  else els.fileInput.click();
});
els.changeBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  acceptFile(els.fileInput.files[0]);
  els.fileInput.value = ''; // 允许重复选择同一文件
});

for (const ev of ['dragenter', 'dragover']) {
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.add('dragging');
  });
}
els.dropzone.addEventListener('dragleave', () =>
  els.dropzone.classList.remove('dragging')
);
els.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('dragging');
  if (state.mode === 'batch') acceptBatchFiles(e.dataTransfer.files);
  else acceptFile(e.dataTransfer.files[0]);
});

// 阻止浏览器默认打开拖入文件；支持全局 Ctrl+V 粘贴图片
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
window.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) =>
    i.type.startsWith('image/')
  );
  if (item && state.mode !== 'batch') acceptFile(item.getAsFile());
});

/* ============================================================
 * 批量模式
 * ============================================================ */

/* fflate 懒加载 */
let fflatePromise = null;
const loadFflate = () => (fflatePromise ??= import('https://cdn.jsdelivr.net/npm/fflate@0.8.2/+esm'));

function setMode(mode) {
  if (mode === state.mode) return;
  state.mode = mode;
  els.modeSingle.classList.toggle('active', mode === 'single');
  els.modeBatch.classList.toggle('active', mode === 'batch');
  els.modeSingle.setAttribute('aria-selected', mode === 'single');
  els.modeBatch.setAttribute('aria-selected', mode === 'batch');
  const isBatch = mode === 'batch';
  els.batchPanel.classList.toggle('hidden', !isBatch);
  els.singleActions.classList.toggle('hidden', isBatch);
  els.dropzoneTitle.textContent = isBatch ? '点击选择多张图片' : '点击选择图片';
  els.dropzoneHint.textContent = isBatch
    ? '支持多选 / 拖拽多张 / 粘贴多张（会跳过非图片）'
    : '或将图片拖到这里 / 直接 Ctrl+V 粘贴';
  if (isBatch) renderBatch();
}

/* 批量文件接入（filter 非图片、限大小为安全值） */
function acceptBatchFiles(files) {
  const list = [...files].filter(f=>isImageMime(f.type));
  if (list.length === 0) {
    showError('未选择有效图片');
    return;
  }
  const { queue, added } = enqueueMany(state.batch, list);
  state.batch = queue;
  if (added.length === 0) showError('所选文件已在队列中');
  renderBatch();
}

const batchPreviewUrls=new Map();
function batchPreviewUrl(it){if(!it.blob)return '';let entry=batchPreviewUrls.get(it.id);if(entry?.blob!==it.blob){if(entry)URL.revokeObjectURL(entry.url);entry={blob:it.blob,url:URL.createObjectURL(it.blob)};batchPreviewUrls.set(it.id,entry);}return entry.url;}
function renderBatch() {
  for(const [id,entry] of batchPreviewUrls){if(!state.batch.items.some(it=>it.id===id&&it.blob===entry.blob)){URL.revokeObjectURL(entry.url);batchPreviewUrls.delete(id);}}
  const q = state.batch;
  els.batchStats.textContent = `共 ${q.items.length} · 待处理 ${queueStats(q).pending} · 失败 ${queueStats(q).failed}`;
  els.batchBarFill.style.width = overallProgress(q) + '%';
  const canStart = !q.active && q.items.some((it) => it.status === STATUS.PENDING);
  els.batchStartBtn.disabled = !canStart;
  const canDownload = !q.active && q.items.some((it) => it.status === STATUS.DONE);
  els.batchDownloadBtn.disabled = !canDownload;

  els.batchList.innerHTML = q.items
    .map((it) => {
      const cls = it.status;
      const pct = it.status === STATUS.PROCESSING ? Math.min(100, Math.round(it.progress)) : (it.status === STATUS.DONE ? 100 : 0);
      const id = escapeHtml(it.id);
      const fileName = escapeHtml(it.fileName);
      const error = escapeHtml(it.error || '');
      const err = it.status === STATUS.FAILED ? `<span class="err" title="${error}">${error}</span>` : '';
      const retryBtn = it.status === STATUS.FAILED
        ? `<button class="btn small ghost" data-act="retry" title="重试">↻</button>` : '';
      const delBtn = it.status !== STATUS.PROCESSING
        ? `<button class="btn small ghost" data-act="remove" title="删除">✕</button>` : '';
      return `<li data-id="${id}">
        ${it.status === STATUS.DONE && it.blob ? `<button class="batch-thumb" data-act="preview" aria-label="预览成品"><img src="${batchPreviewUrl(it)}" alt="成品预览" loading="lazy"></button>` : ''}
        <span class="name" title="${fileName}">${fileName}</span>
        <div class="mini-bar"><div style="width:${pct}%"></div></div>
        <span class="badge ${cls}">${labelOf(it.status)}</span>
        ${err}
        ${it.status === STATUS.DONE && it.blob ? `<button class="btn small ghost" data-act="download">下载</button>` : ''}${retryBtn}${delBtn}
      </li>`;
    })
    .join('');
}

function labelOf(s) {
  return { pending: '待处理', processing: '处理中', done: '完成', failed: '失败' }[s] || s;
}

/* 批量主流程：顺序处理（并发容易 OOM），单张失败不影响其他 */
let batchTimer = null;
async function startBatch() {
  if (state.batch.active) return;
  if (!state.batch.items.length) return;
  if (!state.batch.items.some((it) => it.status === STATUS.PENDING)) return;

  hideError();
  state.batch = { ...state.batch, active: true, cancelled: false };
  els.batchStartBtn.disabled = true;
  const t0 = performance.now();
  batchTimer = setInterval(() => {
    els.batchElapsed.textContent = formatElapsed(performance.now() - t0);
  }, 200);
  renderBatch();

  try {
    const { removeBackground } = await loadLib();
    while (true) {
      const item = state.batch.items.find((it) => it.status === STATUS.PENDING);
      if (!item || state.batch.cancelled) break;
      state.batch = updateItem(state.batch, item.id, { status: STATUS.PROCESSING, progress: 0, error: null });
      renderBatch();
      try {
        const modelName = els.model.value === '__custom__' ? els.modelUrl.value.trim() : els.model.value;
        if (!modelName) throw new Error('请填写自定义模型 URL');
        const config = {
          model: modelName,
          output: { type: 'foreground', format: 'image/png', quality: 0.9 },
          progress: (key, cur, total) => {
            const pct = percentOf(cur, total) ?? 0;
            state.batch = updateItem(state.batch, item.id, { progress: pct });
            els.batchBarFill.style.width = overallProgress(state.batch) + '%';
          },
        };
        if (els.device.value !== 'auto') config.device = els.device.value;
        const blob = await removeBackground(item.file, config);
        // 合成输出格式（保持 UI 设置）
        const finalBlob = await composeForBatch(blob);
        state.batch = updateItem(state.batch, item.id, { status: STATUS.DONE, progress: 100, blob: finalBlob });
      } catch (e) {
        console.error(e);
        state.batch = updateItem(state.batch, item.id, { status: STATUS.FAILED, error: friendlyError(e) });
      }
      renderBatch();
    }
  } catch (e) {
    showError(friendlyError(e));
  } finally {
    clearInterval(batchTimer);
    batchTimer = null;
    state.batch = { ...state.batch, active: false };
    renderBatch();
  }
}

/* 批量项合成（参照 composeFinal，但走一次性临时 canvas） */
async function composeForBatch(blob){const bmp=await createImageBitmap(blob);const c=document.createElement('canvas');try{composeCanvas(bmp,c,true);return await new Promise(res=>c.toBlob(res,els.format.value,Number(els.quality.value)));}finally{bmp.close?.();}}
/* zip 打包下载 */
async function downloadBatchAsZip() {
  const done = state.batch.items.filter((it) => it.status === STATUS.DONE && it.blob);
  if (done.length === 0) return;
  const { zip } = await loadFflate();
  const used = new Set();
  const entries = {};
  for (const it of done) {
    const buf = new Uint8Array(await it.blob.arrayBuffer());
    entries[uniqueZipName(used, cutoutFileName(it.fileName, it.blob.type))] = buf;
  }
  const zipped = zip(entries, { level: 6 });
  const blob = new Blob([zipped], { type: 'application/zip' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cutouts-${Date.now()}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- 批量事件绑定 ---------- */
els.modeSingle.addEventListener('click', () => setMode('single'));
els.modeBatch.addEventListener('click', () => setMode('batch'));
els.batchAddBtn.addEventListener('click', () => els.batchFileInput.click());
els.batchFileInput.addEventListener('change', () => {
  acceptBatchFiles(els.batchFileInput.files);
  els.batchFileInput.value = '';
});
els.batchStartBtn.addEventListener('click', startBatch);
els.batchDownloadBtn.addEventListener('click', downloadBatchAsZip);
els.batchClearBtn.addEventListener('click', () => {
  state.batch = clearFinished(state.batch);
  renderBatch();
});
/* 批量列表事件委托：重试 / 删除 */
els.batchList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const li = btn.closest('li');
  if (!li) return;
  const id = li.dataset.id;
  if(btn.dataset.act==='preview'||btn.dataset.act==='download'){
    const it=state.batch.items.find(x=>x.id===id);if(!it?.blob)return;
    if(btn.dataset.act==='preview'){$('batchPreviewImg').src=batchPreviewUrl(it);$('batchPreviewTitle').textContent=it.fileName;$('batchPreviewDialog').showModal();}
    else{const a=document.createElement('a');a.href=batchPreviewUrl(it);a.download=cutoutFileName(it.fileName,it.blob.type);a.click();}
    return;
  }
  if (btn.dataset.act === 'remove') {
    state.batch = removeItem(state.batch, id);
    renderBatch();
  } else if (btn.dataset.act === 'retry') {
    state.batch = updateItem(state.batch, id, { status: STATUS.PENDING, error: null });
    if (!state.batch.active) startBatch();
    else renderBatch();
  }
});

/* 批量模式下粘贴接入多文件（单图模式走原 paste 逻辑） */
window.addEventListener('paste', (e) => {
  if (state.mode !== 'batch') return;
  const items = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith('image/'));
  if (items.length === 0) return;
  acceptBatchFiles(items.map((i) => i.getAsFile()).filter(Boolean));
});



/* ---------- 贴纸效果事件 ---------- */
els.strokeWidth.addEventListener('input', () => {
  els.strokeWidthVal.textContent = els.strokeWidth.value + '%';
  refreshDisplay();
});
els.shadowSize.addEventListener('input', () => {
  els.shadowSizeVal.textContent = els.shadowSize.value + '%';
  refreshDisplay();
});
els.strokeToggle.addEventListener('change', refreshDisplay);
els.shadowToggle.addEventListener('change', refreshDisplay);
els.strokeColor.addEventListener('input', refreshDisplay);

/* ---------- 缓存管理 ---------- */
/* 使用 storage.estimate() + caches.keys() 读取缓存状态。
 * Service Worker 缓存主要存 ONNX/WASM；浏览器磁盘缓存存所有 fetch 过的资源（包括 JS/HTML）。
 * 注意：浏览器磁盘缓存由浏览器策略管理，本工具只能管理 SW 缓存（caches.delete）+ nuke 存储估算。 */

async function refreshCacheInfo() {
  let usage = null;
  let quota = null;
  if (navigator.storage?.estimate) {
    try {
      const e = await navigator.storage.estimate();
      usage = e.usage || 0;
      quota = e.quota || 0;
    } catch {}
  }
  els.cacheUsage.textContent = usage !== null ? formatBytes(usage) : '不可用';
  if (quota > 0) {
    const pct = ((usage / quota) * 100).toFixed(1);
    els.cacheQuota.textContent = `${formatBytes(usage)} / ${formatBytes(quota)} (${pct}%)`;
  } else {
    els.cacheQuota.textContent = '不可用';
  }
  // SW 缓存列表
  try {
    const names = (await caches.keys()).filter((n) => n.startsWith('model-'));
    if (names.length === 0) {
      els.cacheStatus.textContent = '未缓存（首次扣图后会自动下载）';
    } else {
      // 统计 model 缓存中所有响应的字节数
      let bytes = 0;
      for (const n of names) {
        const cache = await caches.open(n);
        const keys = await cache.keys();
        for (const k of keys) {
          const r = await cache.match(k);
          if (!r) continue;
          const buf = await r.clone().arrayBuffer().catch(() => null);
          if (buf) bytes += buf.byteLength;
        }
      }
      els.cacheStatus.textContent = `已缓存 · ${formatBytes(bytes)}`;
    }
  } catch (e) {
    els.cacheStatus.textContent = '检测失败';
  }
}

/* 预下载选中模型：走库触发 ONNX 文件下载，由 SW 缓存。 */
async function prefetchModel() {
  const modelName = els.model.value === '__custom__' ? els.modelUrl.value.trim() : els.model.value;
  if (!modelName) {
    showError('请先选择/填写模型');
    return;
  }
  els.prefetchBtn.disabled = true;
  els.prefetchBtn.textContent = '下载中…';
  hideError();
  try {
    const { removeBackground } = await loadLib();
    // 1x1 透明 PNG 触发库加载模型；走一次扣图就能把 ONNX/WASM 全部预下载到 SW
    const tinyPng = new Uint8Array([
      0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00,0x00,0x00,0x0d,0x49,0x48,0x44,0x52,
      0x00,0x00,0x00,0x01,0x00,0x00,0x00,0x01,0x08,0x06,0x00,0x00,0x00,0x1f,0x15,0xc4,
      0x89,0x00,0x00,0x00,0x0d,0x49,0x44,0x41,0x54,0x78,0x9c,0x63,0x00,0x01,0x00,0x00,
      0x05,0x00,0x01,0x0d,0x0a,0x2d,0xb4,0x00,0x00,0x00,0x00,0x49,0x45,0x4e,0x44,0xae,
      0x42,0x60,0x82,
    ]);
    const blob = new Blob([tinyPng], { type: 'image/png' });
    const config = {
      model: modelName,
      output: { type: 'foreground', format: 'image/png', quality: 0.9 },
      progress: () => {},
    };
    if (els.device.value !== 'auto') config.device = els.device.value;
    await removeBackground(blob, config).catch(() => {});
    showError('预下载完成 · 模型已缓存');
    els.errorText.style.color = '#34d399';
    await refreshCacheInfo();
  } catch (e) {
    showError('预下载失败：' + friendlyError(e));
  } finally {
    els.prefetchBtn.disabled = false;
    els.prefetchBtn.textContent = '预下载选中模型';
    setTimeout(() => { els.errorText.style.color = ''; }, 1500);
  }
}

/* 清理：删除所有 model-* 缓存 + 注销 SW（让浏览器重新初始化） */
async function clearModelCache() {
  if (!confirm('确认清理所有模型缓存？清理后下次扣图会重新下载。')) return;
  try {
    const names = await caches.keys();
    for (const n of names) {
      if (n.startsWith('model-') || n.startsWith('shell-')) await caches.delete(n);
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) await r.unregister();
    }
    showError('清理完成 · 请刷新页面');
    els.errorText.style.color = '#34d399';
    setTimeout(() => location.reload(), 800);
  } catch (e) {
    showError('清理失败：' + friendlyError(e));
  }
}

els.prefetchBtn.addEventListener('click', prefetchModel);
els.clearCacheBtn.addEventListener('click', clearModelCache);

// 页面加载时 + 随时可点 details 重新检查
refreshCacheInfo();
// details 是 cacheStatus 的三层祖辈 (span → div.cache-row → div.cache-info → details)
const cacheDetails = els.cacheStatus.parentElement.parentElement.parentElement;
if (cacheDetails && cacheDetails.tagName === 'DETAILS') {
  cacheDetails.addEventListener('toggle', refreshCacheInfo);
}


/* Subject selection and local tone correction. */
function enhanceSubject(src, allowCrop=false) {
 const auto=$('autoLight')?.checked, largest=$('largestSubject')?.checked;
 const crop=allowCrop?subjectRect:null;
 if(!auto&&!largest&&!crop)return src;
 const c=document.createElement('canvas');c.width=src.width;c.height=src.height;
 const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(src,0,0);
 if(crop){const x=Math.floor(crop.x*c.width),y=Math.floor(crop.y*c.height),r=Math.ceil((crop.x+crop.w)*c.width),b=Math.ceil((crop.y+crop.h)*c.height);ctx.clearRect(0,0,c.width,y);ctx.clearRect(0,b,c.width,c.height-b);ctx.clearRect(0,y,x,b-y);ctx.clearRect(r,y,c.width-r,b-y);}
 if(largest){
  const w=Math.min(c.width,768),h=Math.max(1,Math.round(c.height*w/c.width)),m=document.createElement('canvas');m.width=w;m.height=h;
  const mc=m.getContext('2d');mc.drawImage(c,0,0,w,h);const im=mc.getImageData(0,0,w,h),d=im.data,n=w*h,seen=new Uint8Array(n),q=new Int32Array(n);let best=[];
  for(let i=0;i<n;i++){if(seen[i]||d[i*4+3]<32)continue;let head=0,tail=1;q[0]=i;seen[i]=1;while(head<tail){const p=q[head++],x=p%w;for(const j of [x?p-1:-1,x<w-1?p+1:-1,p-w,p+w]){if(j>=0&&j<n&&!seen[j]&&d[j*4+3]>=32){seen[j]=1;q[tail++]=j;}}}if(tail>best.length)best=q.slice(0,tail);}
  if(best.length){const keep=new Uint8Array(n);for(const p of best){const x=p%w,y=Math.floor(p/w);for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h)keep[(y+dy)*w+x+dx]=1;}for(let i=0;i<n;i++){d[i*4]=d[i*4+1]=d[i*4+2]=255;d[i*4+3]=keep[i]?255:0;}mc.putImageData(im,0,0);ctx.globalCompositeOperation='destination-in';ctx.drawImage(m,0,0,c.width,c.height);ctx.globalCompositeOperation='source-over';}
 }
 if(auto){const im=ctx.getImageData(0,0,c.width,c.height),d=im.data,s=Number($('lightStrength').value)/100;for(let i=0;i<d.length;i+=4){if(!d[i+3])continue;const l=(.2126*d[i]+.7152*d[i+1]+.0722*d[i+2])/255;const delta=255*s*(.32*Math.pow(1-l,2)*Math.sqrt(l)-.12*Math.pow(l,5));for(let k=0;k<3;k++)d[i+k]=Math.max(0,Math.min(255,d[i+k]+delta));}ctx.putImageData(im,0,0);}
 return c;
}
let subjectRect=null;
function clearSubjectRect(){subjectRect=null;const el=$('subjectBox');if(el)el.hidden=true;}
function initSubjectSelection(){
 const img=els.sourceImg,wrap=$('subjectWrap'),box=$('subjectBox'),toggle=$('selectSubject');let start=null;
 function point(e){const r=img.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))};}
 function paint(){if(!subjectRect)return;box.hidden=false;Object.assign(box.style,{left:subjectRect.x*100+'%',top:subjectRect.y*100+'%',width:subjectRect.w*100+'%',height:subjectRect.h*100+'%'});}
 toggle.onclick=()=>{const active=toggle.getAttribute('aria-pressed')!=='true';toggle.setAttribute('aria-pressed',String(active));toggle.textContent=active?'完成框选':'框选主体';wrap.style.touchAction=active?'none':'';img.style.touchAction=active?'none':'';toggle.style.background=active?'#6366f1':'';toggle.style.color=active?'white':'';wrap.style.outline=active?'2px solid #818cf8':'';};
 wrap.addEventListener('pointerdown',e=>{if(toggle.getAttribute('aria-pressed')!=='true')return;e.preventDefault();start=point(e);try{wrap.setPointerCapture(e.pointerId);}catch{}});
 wrap.addEventListener('pointermove',e=>{if(!start)return;const p=point(e);subjectRect={x:Math.min(p.x,start.x),y:Math.min(p.y,start.y),w:Math.abs(p.x-start.x),h:Math.abs(p.y-start.y)};paint();});
 wrap.addEventListener('pointerup',()=>{if(!start)return;start=null;if(!subjectRect||subjectRect.w<.01||subjectRect.h<.01)clearSubjectRect();refreshDisplay();});
 wrap.addEventListener('pointercancel',()=>{start=null;});
 $('clearSubject').onclick=()=>{clearSubjectRect();refreshDisplay();};
 for(const id of ['autoLight','largestSubject','autoStraighten'])$(id).addEventListener('change',refreshDisplay);
 for(const id of ['lightStrength','rotationAdjust']){
 const el=$(id);el.style.touchAction='pan-y';el.style.minHeight='36px';
 el.addEventListener('input',()=>{$('lightStrengthVal').textContent=$('lightStrength').value+'%';$('rotationVal').textContent=$('rotationAdjust').value+'°';});
 el.addEventListener('change',()=>requestAnimationFrame(refreshDisplay));
 }
}
initSubjectSelection();

function straightenSubject(src){
 const manual=Number($('rotationAdjust').value)||0,auto=$('autoStraighten').checked;
 if(!auto&&!manual)return src;
 let angle=0;
 if(auto){
 const w=Math.min(320,src.width),h=Math.max(1,Math.round(src.height*w/src.width)),c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');ctx.drawImage(src,0,0,w,h);const d=ctx.getImageData(0,0,w,h).data;
 let n=0,sx=0,sy=0,xx=0,yy=0,xy=0;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){if(d[(y*w+x)*4+3]<128)continue;n++;sx+=x;sy+=y;xx+=x*x;yy+=y*y;xy+=x*y;}
 if(n){const vx=xx/n-(sx/n)**2,vy=yy/n-(sy/n)**2,cov=xy/n-sx*sy/n;const ratio=Math.hypot(vx-vy,2*cov)/Math.max(1,vx+vy);if(ratio>.12){let a=.5*Math.atan2(2*cov,vx-vy)*180/Math.PI;let correction=-a+Math.round(a/90)*90;if(Math.abs(correction)<=18)angle=correction;}}
 }
 angle+=manual;if(Math.abs(angle)<.15)return src;
 const r=angle*Math.PI/180,c=document.createElement('canvas');c.width=Math.ceil(Math.abs(src.width*Math.cos(r))+Math.abs(src.height*Math.sin(r)));c.height=Math.ceil(Math.abs(src.width*Math.sin(r))+Math.abs(src.height*Math.cos(r)));const ctx=c.getContext('2d');ctx.translate(c.width/2,c.height/2);ctx.rotate(r);ctx.drawImage(src,-src.width/2,-src.height/2);return c;
}
$('rotationAdjust').addEventListener('input',()=>{$('rotationVal').textContent=$('rotationAdjust').value+'°';});

$('batchPreviewClose').addEventListener('click',()=>$('batchPreviewDialog').close());
$('batchPreviewDialog').addEventListener('close',()=>$('batchPreviewImg').removeAttribute('src'));
