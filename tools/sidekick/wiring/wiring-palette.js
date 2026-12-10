import { pageBindings } from '../../../scripts/block-bus.js';
import {
  parsePaletteUrl, createStudio, createWiringSaver, createCanvas, blocksFromHtml,
  WIRING_PATH, WiringConflictError,
} from './wiring-studio.js';

async function previewResponse(url, fetchImpl) {
  const res = await fetchImpl(url, { cache: 'no-cache', signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Preview ${url.pathname} could not load (HTTP ${res.status})`);
  return res;
}

export async function loadPalette(url, fetchImpl = globalThis.fetch) {
  const ctx = parsePaletteUrl(url);
  const res = await previewResponse(new URL(`/${WIRING_PATH}`, url), fetchImpl);
  const wiring = await res.json();
  const bindings = pageBindings(wiring, ctx.docPath);
  if (!bindings.length) {
    const path = ctx.docPath.endsWith('/') ? `${ctx.docPath}index` : ctx.docPath;
    const page = await previewResponse(new URL(`${path}.plain.html`, url), fetchImpl);
    return { wiring, blocks: blocksFromHtml(await page.text()) };
  }

  const ids = [...new Set(bindings.map(({ blockId }) => blockId).filter(Boolean))];
  const blocks = await Promise.all(ids.map(async (id) => {
    const name = id.replace(/-\d+$/, '');
    const mod = await import(`../../../blocks/${encodeURIComponent(name)}/${encodeURIComponent(name)}.js`);
    return { id, name, ports: mod.wiringPorts };
  }));
  return { wiring, blocks };
}

async function startPalette() {
  const url = new URL(window.location.href);
  const status = document.getElementById('eds-status');
  const context = document.getElementById('eds-context');
  const theme = url.searchParams.get('theme');
  if (theme) document.body.dataset.theme = theme;
  const setStatus = (text) => { status.textContent = text; };
  setStatus('Loading preview wiring…');

  try {
    const ctx = parsePaletteUrl(url);
    if (!ctx.org || !ctx.site) throw new Error('Missing project information. Open Wiring Studio from Sidekick.');
    context.textContent = `${ctx.org}/${ctx.site} · ${ctx.ref} · ${ctx.docPath}`;
    const { wiring, blocks } = await loadPalette(url);
    const studio = createStudio(ctx);
    const save = createWiringSaver(studio, wiring);

    async function commit(json, action) {
      setStatus(`Saving (${action})…`);
      try {
        try {
          await save(json);
        } catch (error) {
          if (!(error instanceof WiringConflictError)) throw error;
          if (!window.confirm('The DA source for /config/wiring.json differs from the wiring you opened.\nSave anyway and overwrite the source?')) {
            setStatus('Save cancelled (source has other changes)');
            return;
          }
          await save(json, { force: true });
        }
      } catch (error) {
        setStatus(`Save failed: ${error.message}`);
        return;
      }
      try {
        // Reflect in the host page's block bus immediately (same-origin
        // parent); a cross-origin host simply relies on the preview.
        const bus = window.parent && window.parent.hlx && window.parent.hlx.blockBus;
        if (bus && typeof bus.applyWiring === 'function') bus.applyWiring(json);
      } catch { /* cross-origin host */ }
      try {
        setStatus('Previewing…');
        await studio.preview([WIRING_PATH]);
        setStatus('Saved · preview requested');
      } catch (error) {
        setStatus(`Saved to DA, but preview failed: ${error.message}`);
      }
    }

    let pending = Promise.resolve();
    const canvas = createCanvas(document.getElementById('eds-canvas-host'), {
      mode: 'schematic',
      pagePath: ctx.docPath,
      onChange: (json, action) => { pending = pending.then(() => commit(json, action)); },
    });
    canvas.setBlocks(blocks);
    canvas.setWiring(wiring);
    setStatus(blocks.length
      ? `Ready · ${blocks.length} block${blocks.length === 1 ? '' : 's'} · ${ctx.docPath}`
      : 'No blocks found in this document yet.');
  } catch (error) {
    setStatus(`Error: ${error.message}`);
  }
}

if (typeof document !== 'undefined') startPalette();
