import { api, post } from './api.js';
import { esc } from './presenter.js';
export function backup(component, model, today) {
  const view = component.view;
  const $ = (id) => view.find(id);
  const msg = (text, error = false) => component.emit('status', { text, error });
  component.on($('shutdownApp'), 'click', 'shutdownApp', async () => {
    if (!view.confirm('買掛管理を終了しますか？\n未保存の入力がある場合は、先に保存してください。')) return;
    $('shutdownApp').disabled = true;
    try {
      await api('/api/shutdown', { method: 'POST', headers: { 'X-Kaikake-Shutdown': 'confirmed' } });
      $('shutdownStatus').textContent = 'アプリを終了しました。このタブを閉じてください。';
    } catch (error) {
      $('shutdownStatus').textContent = error.message;
      $('shutdownApp').disabled = false;
    }
  });
  component.on($('makeBackup'), 'click', 'makeBackup', async () => {
    try {
      let d = await post('/api/backup', {});
      msg('バックアップ作成: ' + d.file);
      loadBackups();
    } catch (e) {
      msg(e.message, true);
    }
  });
  async function loadBackups() {
    try {
      $('backupList').innerHTML = (await api('/api/backups'))
        .map((x) => '<div>' + esc(x) + '</div>')
        .join('');
    } catch (e) {
      msg(e.message, true);
    }
  }
  return { load: loadBackups };
}
