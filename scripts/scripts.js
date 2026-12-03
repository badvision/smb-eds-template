import './block-bus.js';

async function decorate() {
  const blocks = document.querySelectorAll('main [data-block-name]');
  const count = {};
  for (const block of blocks) {
    const name = block.dataset.blockName;
    count[name] = (count[name] || 0) + 1;
    const id = `${name}-${count[name]}`;
    block.setAttribute('data-wiring-block-id', id);
    const mod = await import(`/blocks/${name}/${name}.js`);
    await mod.decorate(block, id);
  }

  await window.hlx.blockBus.start();

  const sk = document.querySelector('aem-sidekick');
  if (sk) {
    let wired = false;
    const onToggle = async () => {
      if (wired) return;
      wired = true;
      const overlay = await import('/tools/sidekick/wiring/wiring-overlay.js');
      await overlay.init();
    };
    sk.addEventListener('custom:wiring-toggle', onToggle);
    sk.addEventListener('sidekick-ready', () => {}, { once: true });
  }
}

if (document.readyState !== 'loading') {
  decorate();
} else {
  document.addEventListener('DOMContentLoaded', decorate, { once: true });
}
