(() => {
  'use strict';

  const isStandaloneImage = () => document.contentType?.startsWith('image/');
  let lastRightClickedImg = '';
  let dragHint = null;
  let droppedOnSamePage = false;

  const extractImageUrl = (e) => {
    if (isStandaloneImage()) return location.href;

    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];

    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;

      if (node.tagName === 'IMG') {
        const src = node.currentSrc || node.src || node.getAttribute('src');
        if (src) return src;
      }

      if (node.shadowRoot) {
        const shadowImg = node.shadowRoot.querySelector('img');
        if (shadowImg && (shadowImg.currentSrc || shadowImg.src)) {
          return shadowImg.currentSrc || shadowImg.src;
        }
      }

      const bg = getComputedStyle(node).backgroundImage;
      if (bg && bg !== 'none' && bg.startsWith('url(')) {
        const match = bg.match(/^url\(["']?(.*?)["']?\)$/);
        if (match && match[1] && !match[1].startsWith('data:image/svg+xml')) {
          return match[1];
        }
      }
    }

    const imagusHost = document.querySelector('imagus-popup, #imagus');
    if (imagusHost) {
      const hoveredLink = document.querySelector('a:hover[href]');
      if (hoveredLink && /\.(jpe?g|png|gif|webp|avif|bmp|ico)(\?.*)?$/i.test(hoveredLink.href)) {
        return hoveredLink.href;
      }
    }

    return '';
  };

  const getOrCreateDragHint = () => {
    if (dragHint) return dragHint;
    dragHint = document.createElement('div');
    dragHint.id = 'b64-drag-hint';
    dragHint.textContent = 'Drop image on its own page to open directly in base64EncodeCompressConvert';
    Object.assign(dragHint.style, {
      position: 'fixed',
      zIndex: '2147483647',
      display: 'none',
      pointerEvents: 'none',
      background: 'rgba(20, 20, 20, 0.88)',
      color: '#fff',
      padding: '6px 12px',
      borderRadius: '6px',
      fontSize: '12px',
      fontFamily: 'system-ui, sans-serif',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
      whiteSpace: 'nowrap',
      transform: 'translate(14px, 14px)'
    });
    document.body.appendChild(dragHint);
    return dragHint;
  };

  const hideDragHint = () => {
    if (dragHint) dragHint.style.display = 'none';
  };

  const setupStandalonePage = () => {
    if (!isStandaloneImage()) return;
    document.documentElement.style.height = '100%';
    document.documentElement.draggable = true;
    document.body.style.minHeight = '100vh';
    document.body.style.margin = '0';
    document.body.draggable = true;
  };

  if (document.readyState === 'loading') {
    addEventListener('DOMContentLoaded', setupStandalonePage);
  } else {
    setupStandalonePage();
  }

  addEventListener('contextmenu', (e) => {
    const found = extractImageUrl(e);
    if (found) {
      lastRightClickedImg = found;
    } else if (!e.target?.closest?.('imagus-popup, #imagus')) {
      lastRightClickedImg = '';
    }
  }, true);

  addEventListener('dragstart', (e) => {
    if (!isStandaloneImage() || !e.dataTransfer) return;

    droppedOnSamePage = false;

    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/uri-list', location.href);
    e.dataTransfer.setData('text/plain', location.href);

    const img = document.querySelector('img');
    if (img) {
      e.dataTransfer.setDragImage(img, img.width / 2, img.height / 2);
    }

    const hint = getOrCreateDragHint();
    hint.style.left = `${e.clientX}px`;
    hint.style.top = `${e.clientY}px`;
    hint.style.display = 'block';
  });

  addEventListener('drag', (e) => {
    if (!dragHint || dragHint.style.display === 'none') return;
    dragHint.style.opacity = e.clientY <= 0 ? '0' : '1';
    if (e.clientX > 0 && e.clientY > 0) {
      dragHint.style.left = `${e.clientX}px`;
      dragHint.style.top = `${e.clientY}px`;
    }
  });

  addEventListener('dragover', (e) => {
    if (isStandaloneImage()) {
      e.preventDefault();
    }
  });

  addEventListener('drop', (e) => {
    hideDragHint();
    if (isStandaloneImage()) {
      e.preventDefault();
      droppedOnSamePage = true;
    }
  });

  addEventListener('dragend', () => {
    hideDragHint();
    if (isStandaloneImage() && droppedOnSamePage) {
      chrome.runtime.sendMessage({ type: 'ENCODE_URL', url: location.href });
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'GET_TARGET_IMAGE') return;

    let targetImg = isStandaloneImage() ? location.href : lastRightClickedImg;
    if (!targetImg && msg.fallbackLink && /\.(jpe?g|png|gif|webp|avif|bmp|ico)(\?.*)?$/i.test(msg.fallbackLink)) {
      targetImg = msg.fallbackLink;
    }
    if (!targetImg) {
      targetImg = prompt('Enter image URL to encode:') || '';
    }

    sendResponse({ url: targetImg });
  });
})();
