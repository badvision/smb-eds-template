/**
 * consent-embed — consent-gated third-party embeds.
 *
 * Binding row (wiring.json `bindings` sheet):
 *   embedUrl         third-party URL to embed (YouTube / Vimeo / generic)
 *   consentCategory  'functional' | 'marketing' | 'analytics'
 *   label            short title shown on the consent placeholder
 *
 * `functional` embeds always load (no consent needed). Other categories load
 * only on explicit consent: the placeholder "Load content" button, or a
 * `consentState` (`{ categories: [...] }`) emission from a consent manager.
 *
 * Ports: in `consentState` · out `embedLoaded` (`{ url }`) fired once the
 * iframe's `load` event fires. The iframe loads at most once.
 */

export const wiringPorts = { inputs: ['consentState'], outputs: ['embedLoaded'] };

export async function decorate(block, id) {
  const bus = window.hlx.blockBus;
  bus.register(id, 'consent-embed', wiringPorts);

  let binding = null;
  let loaded = false;

  bus.onBinding(id, (row) => {
    if (!row) return;
    binding = row;
    renderPlaceholder(block, row);
    if (row.consentCategory === 'functional') loadIframe();
  });

  bus.on(id, 'consentState', (s) => {
    if (binding && s && Array.isArray(s.categories) && s.categories.includes(binding.consentCategory)) {
      loadIframe();
    }
  });

  function renderPlaceholder(block, row) {
    block.classList.add('block', 'consent-embed');
    block.textContent = '';

    const placeholder = document.createElement('div');
    placeholder.className = 'consent-embed-placeholder';

    const label = document.createElement('p');
    label.className = 'consent-embed-label';
    label.textContent = row.label || 'Embedded content';
    placeholder.append(label);

    if (row.consentCategory !== 'functional') {
      const note = document.createElement('p');
      note.className = 'consent-embed-note';
      note.textContent = `This ${row.consentCategory || 'third-party'} content is loaded only after you allow it.`;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'consent-embed-btn';
      button.textContent = 'Load content';
      button.addEventListener('click', () => loadIframe());

      placeholder.append(note, button);
    }

    block.append(placeholder);
  }

  function loadIframe() {
    if (loaded || !binding || !binding.embedUrl) return;
    loaded = true;

    const placeholder = block.querySelector('.consent-embed-placeholder');
    if (!placeholder) return;

    let title = 'Embedded content';
    try {
      title = `Content from ${new URL(binding.embedUrl).hostname}`;
    } catch {
      // unparseable URL: keep the default title and embed the raw href
    }

    const container = document.createElement('div');
    container.className = 'consent-embed-media';

    const iframe = document.createElement('iframe');
    iframe.src = embedSrc(binding.embedUrl);
    iframe.loading = 'lazy';
    iframe.allow = 'encrypted-media';
    iframe.allowFullscreen = true;
    iframe.title = title;
    iframe.addEventListener('load', () => {
      bus.emit(id, 'embedLoaded', { url: binding.embedUrl });
    });

    container.append(iframe);
    placeholder.replaceWith(container);
  }

  /** Map a share URL to its embeddable URL (YouTube / Vimeo / generic). */
  function embedSrc(href) {
    try {
      const url = new URL(href);
      if (url.hostname.includes('youtu.be')) {
        const vid = url.pathname.split('/')[1] || '';
        if (vid) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(vid)}`;
      }
      if (url.hostname.includes('youtube.com')) {
        const v = url.searchParams.get('v') || '';
        if (v) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v)}`;
        const shorts = url.pathname.match(/^\/shorts\/([^/]+)/);
        if (shorts) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(shorts[1])}`;
      }
      if (url.hostname.includes('vimeo.com')) {
        const vid = url.pathname.split('/')[1] || '';
        if (vid) return `https://player.vimeo.com/video/${vid}`;
      }
      return url.href;
    } catch {
      return href;
    }
  }
}
