const $ = (id) => document.getElementById(id);
const capture = $('capturePreview');
const dialog = $('captureEditor');
const canvas = $('captureCanvas');
const context = canvas.getContext('2d');
const original = document.createElement('canvas');
const noteInput = $('captureNote');
const undo = $('captureUndo');
const annotations = [];
let activeStroke;
let pointer;
let filename;

function status(id, text) {
  const element = $(id);
  element.textContent = text;
  element.hidden = !text;
}

function redraw() {
  const notes = annotations.filter(({ note }) => note);
  const fontSize = Math.max(16, Math.round(original.width / 64));
  const lineHeight = fontSize * 1.5;
  const height = original.height + (notes.length ? lineHeight * notes.length + 20 : 0);
  if (canvas.width !== original.width) canvas.width = original.width;
  if (canvas.height !== height) canvas.height = height;
  context.drawImage(original, 0, 0);
  context.strokeStyle = '#b42318';
  context.lineWidth = Math.max(3, original.width / 320);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  for (const { points } of annotations) {
    if (!points) continue;
    const [first, ...rest] = points;
    context.beginPath();
    context.moveTo(first.x, first.y);
    context.lineTo(first.x + 0.01, first.y);
    for (const { x, y } of rest) context.lineTo(x, y);
    context.stroke();
  }
  if (notes.length) {
    context.fillStyle = '#fff';
    context.fillRect(0, original.height, canvas.width, canvas.height - original.height);
    context.fillStyle = '#233047';
    context.font = fontSize + 'px Meiryo, sans-serif';
    context.textBaseline = 'middle';
    notes.forEach(({ note }, index) => {
      context.fillText(note, 12, original.height + 10 + (index + 0.5) * lineHeight, canvas.width - 24);
    });
  }
  undo.disabled = !annotations.length;
}

function previewCrop(video) {
  const frame = $('previewFrame');
  const bounds = frame.getBoundingClientRect();
  const stage = frame.parentElement;
  const clip = stage.getBoundingClientRect();
  const left = Math.max(0, bounds.left, clip.left);
  const top = Math.max(0, bounds.top, clip.top);
  const right = Math.min(innerWidth, bounds.right, clip.left + stage.clientWidth);
  const bottom = Math.min(innerHeight, bounds.bottom, clip.top + stage.clientHeight);
  if (right <= left || bottom <= top) throw Error('プレビューが画面内にありません。');
  const scaleX = video.videoWidth / innerWidth;
  const scaleY = video.videoHeight / innerHeight;
  return [left * scaleX, top * scaleY, (right - left) * scaleX, (bottom - top) * scaleY];
}

capture.addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    status('captureStatus', 'スクショは対応ブラウザ（Edge または Chrome）でお試しください。');
    return;
  }
  capture.disabled = true;
  status('captureStatus', '共有するタブに、この「UIプレビュー」を選んでください。');
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    });
    const track = stream.getVideoTracks()[0];
    const surface = track.getSettings().displaySurface;
    if (surface && surface !== 'browser') {
      status('captureStatus', '共有する対象に、このブラウザタブを選んでください。');
      return;
    }
    const frame = $('previewFrame');
    const regionCapture = typeof track.cropTo === 'function' && typeof window.CropTarget?.fromElement === 'function';
    if (regionCapture) {
      try {
        await track.cropTo(await window.CropTarget.fromElement(frame));
      } catch {
        status('captureStatus', '共有する対象に、このUIプレビューのタブを選んでください。');
        return;
      }
    }
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const crop = regionCapture
      ? [0, 0, video.videoWidth, video.videoHeight]
      : previewCrop(video);
    original.width = Math.round(crop[2]);
    original.height = Math.round(crop[3]);
    original.getContext('2d').drawImage(video, ...crop, 0, 0, original.width, original.height);
    video.srcObject = null;
    filename = ['ui-preview', $('previewScreen').value, $('previewWidth').value + 'px', $('previewState').value].join('-') + '.png';
    annotations.length = 0;
    noteInput.value = '';
    status('captureEditorStatus', '');
    status('captureStatus', '');
    redraw();
    dialog.showModal();
  } catch (error) {
    status('captureStatus', error.name === 'NotAllowedError'
      ? 'スクショを撮るには、このタブの共有を許可してください。'
      : 'スクショを撮れませんでした。プレビューを表示して、もう一度お試しください。');
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    capture.disabled = false;
  }
});

function point(event) {
  const box = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - box.left) * canvas.width / box.width,
    y: Math.min(original.height, (event.clientY - box.top) * canvas.height / box.height),
  };
}
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || activeStroke) return;
  const start = point(event);
  if (start.y >= original.height) return;
  pointer = event.pointerId;
  canvas.setPointerCapture(pointer);
  activeStroke = { points: [start] };
  annotations.push(activeStroke);
  redraw();
});
canvas.addEventListener('pointermove', (event) => {
  if (!activeStroke || event.pointerId !== pointer) return;
  activeStroke.points.push(point(event));
  redraw();
});
canvas.addEventListener('lostpointercapture', (event) => {
  if (event.pointerId === pointer) activeStroke = undefined;
});

function addNote() {
  const note = noteInput.value.trim();
  if (!note) return;
  annotations.push({ note });
  noteInput.value = '';
  redraw();
}
$('captureAddNote').addEventListener('click', addNote);
noteInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    addNote();
  }
});
undo.addEventListener('click', () => {
  annotations.pop();
  redraw();
});
$('captureClose').addEventListener('click', () => dialog.close());
$('captureSave').addEventListener('click', () => {
  addNote();
  canvas.toBlob((png) => {
    if (!png) {
      status('captureEditorStatus', 'PNGを作成できませんでした。');
      return;
    }
    const url = URL.createObjectURL(png);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
});
