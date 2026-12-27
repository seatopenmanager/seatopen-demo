'use strict';
const $ = id => document.getElementById(id);
const encoder = new TextEncoder();
const statusNames = { new: '새 요청', forwarded: '전달됨', applied: '반영됨' };
const groups = [[3, '검토 중(대표 확인 대기)'], [0, '01 확정반영'], [1, '02 결정필요'], [2, '보류']];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
let key, catalog, proof;
let rows = [], synced = false, index = -1, imageUrl, imageRequest;
let transform, marking = false, selected, draft, editing, confirming, busy = false;
const stage = $('stage');
const desktop = matchMedia('(min-width: 900px)');
const requestVersion = '0.1.7';
const reviewVersion = '0.1.6-review';
const versionLabel = version => version === reviewVersion ? '0.1.6 검토 중 시안' : version + ' 수정 요청';
let versionFilter = '';
const pointers = new Map();
let moved, priorTap, pinch, lastWidth, lastHeight;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function derive(password, salt, type) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [type]);
  const params = { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' };
  if (type === 'deriveKey') {
    return crypto.subtle.deriveKey(params, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  }
  const bits = await crypto.subtle.deriveBits(params, material, 256);
  return Array.from(new Uint8Array(bits), byte => byte.toString(16).padStart(2, '0')).join('');
}

function decrypt(secret, bytes, label) {
  return crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(label),
  }, secret, bytes.slice(12));
}

async function download(file, signal) {
  const response = await fetch('./' + file, { signal });
  if (!response.ok) throw Error('download');
  return new Uint8Array(await response.arrayBuffer());
}

$('lock').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('lock').querySelector('button');
  button.disabled = true;
  $('lock-status').textContent = '';
  let password = $('password').value;
  try {
    const bytes = await download('catalog.bin', AbortSignal.timeout(20000));
    key = await derive(password, bytes.slice(0, 16), 'deriveKey');
    const plain = await decrypt(key, bytes.slice(16), 'catalog.bin');
    const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'));
    catalog = await new Response(stream).json();
    proof = await derive(password, encoder.encode('seatopen/mockup-review/v1/rpc'), 'deriveBits');
    $('lock').hidden = true;
    $('catalog').hidden = false;
    renderCatalog();
    await syncComments();
  } catch (error) {
    $('lock-status').textContent = error.name === 'OperationError' ?
      '비밀번호가 맞지 않습니다' : '시안 목록을 불러오지 못했습니다. 다시 시도해 주세요.';
  } finally {
    password = '';
    $('password').value = '';
    button.disabled = false;
  }
});

async function rpc(action, values = {}) {
  const response = await fetch(catalog.url + '/rest/v1/rpc/mockup_review', {
    method: 'POST',
    headers: { apikey: catalog.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ proof, action, ...values }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('rpc');
  return response.json();
}

async function syncComments() {
  $('sync').hidden = true;
  $('sync-status').textContent = '코멘트를 불러오는 중';
  try {
    const all = [];
    for (;;) {
      const page = await rpc('list', { after_number: all.at(-1)?.number || 0 });
      all.push(...page);
      if (page.length < 500) break;
    }
    rows = all;
    synced = true;
    $('sync-status').textContent = '';
  } catch {
    $('sync-status').textContent = '코멘트를 불러오지 못했습니다';
    $('sync').hidden = false;
  }
  renderCatalog();
  if (index >= 0) renderComments();
}
$('sync').onclick = syncComments;

function rowVersion(row) {
  return row.review_version || '0.1.6';
}

function matchesVersion(row) {
  return !versionFilter || rowVersion(row) === versionFilter;
}

function belongsToImage(row, item) {
  return item && (row.file_name === item.file || row.file_name === item.legacyFile);
}

function setVersionFilter(value) {
  versionFilter = value;
  for (const id of ['catalog-version', 'viewer-version']) $(id).value = value;
  renderCatalog();
  if (index >= 0) renderComments();
}

for (const id of ['catalog-version', 'viewer-version'])
  $(id).onchange = event => setVersionFilter(event.target.value);

function renderCatalog() {
  const expanded = $('groups').querySelector('details')?.open;
  $('groups').replaceChildren();
  for (const [group, name] of groups) {
    const items = catalog.items.filter(item => item.group === group);
    if (!items.length) continue;
    const block = element(group === 2 ? 'details' : 'section', undefined, 'group');
    if (group === 2) block.open = Boolean(expanded);
    const heading = group === 1 && items.some(item => item.legacyFile) ? '결정 반영' : name;
    block.append(element(group === 2 ? 'summary' : 'h2', heading));
    catalog.items.forEach((item, position) => {
      if (item.group !== group) return;
      const label = title(item);
      const tile = element('button', undefined, 'tile');
      tile.title = item.question ? label + ' · ' + item.question : label;
      tile.onclick = () => openImage(position);
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = 'data:image/webp;base64,' + item.thumb;
      const count = rows.filter(row => belongsToImage(row, item) && row.status !== 'applied' && matchesVersion(row)).length;
      const captions = element('span', undefined, 'tile-captions');
      captions.append(element('span', label, 'ellipsis'));
      if (item.question) captions.append(element('span', item.question, 'ellipsis question'));
      tile.append(image, captions,
        element('span', synced ? '남은 ' + count + '건' : '확인 중', 'count'));
      block.append(tile);
    });
    $('groups').append(block);
  }
}

function title(item) {
  return (item.question || item.group === 3 ? '결정 ' : '') + item.number + ' · ' + item.title;
}

function currentRows() {
  return rows.filter(row => belongsToImage(row, catalog.items[index]) && matchesVersion(row))
    .sort((a, b) => a.number - b.number);
}

async function openImage(position) {
  if (position < 0 || position >= catalog.items.length) return;
  imageRequest?.abort();
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = null;
  const request = new AbortController();
  imageRequest = request;
  index = position;
  const item = catalog.items[index];
  stage.style.setProperty('--image-ratio', item.width + ' / ' + item.height);
  $('catalog').hidden = true;
  $('viewer').hidden = false;
  $('image-title').textContent = title(item);
  $('image-title').title = title(item);
  $('image-question').textContent = item.question || '';
  $('image-question').hidden = !item.question;
  $('picture').hidden = true;
  $('picture').alt = title(item);
  $('image-status').textContent = '그림을 불러오는 중';
  $('previous').disabled = index === 0;
  $('next').disabled = index === catalog.items.length - 1;
  selected = null;
  setMark(false);
  resetView();
  renderComments();
  window.scrollTo(0, 0);
  try {
    const bytes = await download(item.asset, AbortSignal.any([request.signal, AbortSignal.timeout(20000)]));
    const plain = await decrypt(key, bytes, item.asset);
    if (request.signal.aborted) return;
    imageUrl = URL.createObjectURL(new Blob([plain], { type: 'image/webp' }));
    $('picture').src = imageUrl;
    await $('picture').decode();
    if (request.signal.aborted) return;
    $('picture').hidden = false;
    $('image-status').textContent = '';
    $('mark').disabled = false;
  } catch {
    if (!request.signal.aborted) $('image-status').textContent = '그림을 열지 못했습니다. 목록에서 다시 열어 주세요.';
  }
}

$('back').onclick = () => {
  imageRequest?.abort();
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = null;
  $('picture').removeAttribute('src');
  index = -1;
  $('viewer').hidden = true;
  $('catalog').hidden = false;
  renderCatalog();
};
$('previous').onclick = () => openImage(index - 1);
$('next').onclick = () => openImage(index + 1);
$('mark').onclick = () => setMark(!marking);
$('fit').onclick = resetView;

function setMark(active) {
  marking = active;
  priorTap = null;
  stage.classList.toggle('placing', active);
  $('mark').disabled = $('picture').hidden;
  $('mark').setAttribute('aria-pressed', String(active));
  $('gesture-status').textContent = active
    ? (desktop.matches ? '코멘트를 남길 위치를 클릭하세요' : '코멘트를 남길 위치를 톡 눌러 주세요')
    : (desktop.matches ? '휠로 확대하고 끌어서 이동하세요' : '');
}

function resetView() {
  const item = catalog.items[index];
  const widthFit = stage.clientWidth / item.width;
  const fit = desktop.matches ? widthFit : Math.min(widthFit, stage.clientHeight / item.height);
  lastWidth = stage.clientWidth;
  lastHeight = stage.clientHeight;
  transform = { w: item.width * fit, h: item.height * fit, x: 0, y: 0, scale: 1 };
  paint();
}

function paint() {
  const t = transform;
  const width = t.w * t.scale;
  const height = t.h * t.scale;
  t.x = width < stage.clientWidth ? (stage.clientWidth - width) / 2 : clamp(t.x, stage.clientWidth - width, 0);
  t.y = height < stage.clientHeight ? (stage.clientHeight - height) / 2 : clamp(t.y, stage.clientHeight - height, 0);
  const style = $('picture').style;
  style.width = t.w + 'px';
  style.height = t.h + 'px';
  style.transform = 'translate(' + t.x + 'px,' + t.y + 'px) scale(' + t.scale + ')';
  for (const pin of $('pins').children) {
    pin.style.left = t.x + Number(pin.dataset.x) * width + 'px';
    pin.style.top = t.y + Number(pin.dataset.y) * height + 'px';
  }
}

function zoom(scale, from, to = from) {
  const t = transform;
  const next = clamp(scale, 1, 8);
  const ratio = next / t.scale;
  t.x = to.x - (from.x - t.x) * ratio;
  t.y = to.y - (from.y - t.y) * ratio;
  t.scale = next;
  paint();
}

stage.addEventListener('wheel', event => {
  if (!desktop.matches || $('picture').hidden || !event.deltaY) return;
  event.preventDefault();
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1);
  zoom(transform.scale * Math.exp(clamp(-pixels * 0.0025, -1, 1)), point(event));
}, { passive: false });

desktop.addEventListener('change', () => {
  if (index >= 0) {
    resetView();
    setMark(marking);
  }
});

function focusPin(row) {
  selected = row.id;
  const t = transform;
  t.scale = Math.max(t.scale, 3);
  t.x = stage.clientWidth / 2 - row.x * t.w * t.scale;
  t.y = stage.clientHeight / 2 - row.y * t.h * t.scale;
  renderComments();
  stage.scrollIntoView({ block: 'nearest' });
}

function makePin(row, pending = false) {
  const pin = element('button', undefined, 'pin');
  pin.dataset.x = row.x;
  pin.dataset.y = row.y;
  pin.setAttribute('aria-label', pending ? '새 코멘트 위치' : row.number + '번 코멘트');
  pin.classList.toggle('selected', pending || selected === row.id);
  pin.append(element('span', pending ? '＋' : row.number));
  pin.disabled = pending;
  if (!pending) pin.onclick = () => openSheet(row);
  return pin;
}

function renderComments() {
  const list = $('comments');
  $('pins').replaceChildren();
  list.replaceChildren();
  for (const row of currentRows()) {
    $('pins').append(makePin(row));
    const button = element('button', undefined, 'comment-row');
    button.title = row.body;
    button.onclick = () => focusPin(row);
    const version = rowVersion(row);
    button.append(element('span', row.number + '번', 'number'),
      element('span', version === reviewVersion ? '0.1.6 검토 중' : version, 'version-tag'),
      element('span', row.body, 'ellipsis'),
      element('span', statusNames[row.status], 'state'));
    list.append(button);
  }
  if (draft && !editing) $('pins').append(makePin(draft, true));
  paint();
}

function point(event) {
  const box = stage.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}
function pinchMeasure() {
  const [a, b] = pointers.values();
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

stage.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.target.closest('.pin') || $('picture').hidden || pointers.size >= 2) return;
  stage.setPointerCapture(event.pointerId);
  const location = point(event);
  if (!pointers.size) moved = false;
  pointers.set(event.pointerId, { ...location, start: location, time: performance.now() });
  if (pointers.size === 2) {
    moved = true;
    priorTap = null;
    pinch = pinchMeasure();
  }
});
stage.addEventListener('pointermove', event => {
  const previous = pointers.get(event.pointerId);
  if (!previous) return;
  const next = point(event);
  pointers.set(event.pointerId, { ...previous, ...next });
  if (pointers.size === 2) {
    const measurement = pinchMeasure();
    zoom(transform.scale * measurement.distance / pinch.distance, pinch.center, measurement.center);
    pinch = measurement;
    return;
  }
  if (Math.hypot(next.x - previous.start.x, next.y - previous.start.y) > (event.pointerType === 'mouse' ? 4 : 9))
    moved = true;
  if (moved) {
    priorTap = null;
    transform.x += next.x - previous.x;
    transform.y += next.y - previous.y;
    paint();
  }
});
function endPointer(event) {
  const pointer = pointers.get(event.pointerId);
  if (!pointer) return;
  pointers.delete(event.pointerId);
  if (pointers.size || moved || event.type !== 'pointerup'
    || (event.pointerType !== 'mouse' && performance.now() - pointer.time > 450)) return;
  const location = point(event);
  const t = transform;
  if (marking) {
    const x = (location.x - t.x) / (t.w * t.scale);
    const y = (location.y - t.y) / (t.h * t.scale);
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) openSheet(null, { x, y });
    return;
  }
  const time = performance.now();
  if (priorTap && time - priorTap.time < 330 && Math.hypot(location.x - priorTap.x, location.y - priorTap.y) < 28) {
    zoom(t.scale > 1 ? 1 : 2.6, location);
    priorTap = null;
  } else {
    priorTap = { ...location, time };
  }
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
  stage.addEventListener(event, endPointer);
new ResizeObserver(() => {
  if (index >= 0 && (lastWidth !== stage.clientWidth || lastHeight !== stage.clientHeight)) resetView();
}).observe(stage);

function openSheet(row, coords) {
  setMark(false);
  editing = row;
  selected = row?.id || null;
  const item = catalog.items[index];
  draft = row || { ...coords, id: crypto.randomUUID(), file_name: item.file,
    review_version: item.reviewVersion || requestVersion };
  confirming = false;
  $('sheet-title').textContent = row ? row.number + '번 코멘트' : '코멘트';
  $('sheet-version').textContent = versionLabel(rowVersion(draft));
  $('comment-detail').textContent = row?.body || '';
  $('comment-text').value = row?.body || '';
  $('comment-text').hidden = Boolean(row);
  $('save').textContent = row ? '고치기' : '저장';
  $('cancel').textContent = row ? '닫기' : '취소';
  $('remove').hidden = !row;
  $('sheet-status').textContent = '';
  renderComments();
  $('sheet').showModal();
}
$('cancel').onclick = () => { if (!busy) $('sheet').close(); };
$('sheet').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
$('sheet').addEventListener('close', () => {
  draft = null;
  editing = null;
  renderComments();
});

async function modify(action, values) {
  if (busy) return;
  busy = true;
  for (const id of ['save', 'remove', 'cancel']) $(id).disabled = true;
  $('comment-text').readOnly = true;
  $('sheet-status').textContent = '';
  try {
    const result = await rpc(action, { comment_id: draft.id, ...values });
    if (result) {
      rows = rows.filter(row => row.id !== draft.id);
      if (action !== 'delete') rows.push(result);
    }
    $('sheet').close();
    if (action.startsWith('add_') && versionFilter && versionFilter !== rowVersion(draft))
      setVersionFilter(rowVersion(draft));
    renderCatalog();
  } catch {
    $('sheet-status').textContent = action === 'delete' ? '지우지 못했습니다. 다시 시도해 주세요.' : '저장 안 됨, 다시 시도';
  } finally {
    busy = false;
    $('comment-text').readOnly = false;
    for (const id of ['save', 'remove', 'cancel']) $(id).disabled = false;
  }
}

$('editor').addEventListener('submit', event => {
  event.preventDefault();
  if (busy) return;
  if (editing && $('comment-text').hidden) {
    if (confirming) return;
    $('comment-detail').textContent = '';
    $('comment-text').hidden = false;
    $('comment-text').focus();
    $('remove').hidden = true;
    $('save').textContent = '저장';
    $('cancel').textContent = '취소';
    return;
  }
  const body = $('comment-text').value.trim();
  if (!body) {
    $('sheet-status').textContent = '수정 요청을 적어 주세요';
    return;
  }
  if (editing) {
    void modify('edit', { content: body, expected_version: editing.version });
  } else {
    const action = rowVersion(draft) === reviewVersion ? 'add_review_016' : 'add_017';
    void modify(action, { content: body, file: draft.file_name, px: draft.x, py: draft.y });
  }
});

$('remove').onclick = () => {
  if (!confirming) {
    confirming = true;
    $('sheet-title').textContent = '이 코멘트를 지울까요?';
    $('save').hidden = true;
    $('cancel').textContent = '취소';
    return;
  }
  void modify('delete', { expected_version: editing.version });
};
$('sheet').addEventListener('close', () => { $('save').hidden = false; });
