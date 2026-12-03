const MENU_ID = 'encode-image-base64';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'base64EncodeCompressConvert',
    contexts: ['image', 'page', 'link']
  });
});

const resolveUrl = (rawUrl, baseUrl) => {
  if (!rawUrl) return '';
  if (/^(data:|blob:)/i.test(rawUrl)) return rawUrl;

  try {
    return new URL(rawUrl, baseUrl || undefined).href;
  } catch {
    return rawUrl;
  }
};

const openEncoder = async (imageUrl = '', rawHtml = '', pageUrl = '', filename = '') => {
  const base = chrome.runtime.getURL('encoder.html');
  const fullUrl = resolveUrl(imageUrl, pageUrl);
  const existingTabs = await chrome.tabs.query({ url: `${base}*` });

  if (existingTabs.length > 0) {
    const targetTab = existingTabs[0];
    await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
    await chrome.tabs.update(targetTab.id, { active: true });

    if (fullUrl) {
      try {
        // Wait for an explicit ACK from encoder.js so discarded/loading tabs fall back cleanly
        const ack = await chrome.tabs.sendMessage(targetTab.id, {
          type: 'ADD_IMAGE',
          url: fullUrl,
          html: rawHtml,
          filename
        });
        if (!ack?.ok) throw new Error('No ACK');
      } catch {
        await chrome.storage.local.set({
          pendingData: { url: fullUrl, html: rawHtml, filename }
        });
        if (targetTab.url === `${base}?pending=1`) {
          await chrome.tabs.reload(targetTab.id);
        } else {
          await chrome.tabs.update(targetTab.id, { url: `${base}?pending=1` });
        }
      }
    }
    return;
  }

  if (fullUrl.startsWith('data:') || rawHtml) {
    await chrome.storage.local.set({
      pendingData: { url: fullUrl, html: rawHtml, filename }
    });
    chrome.tabs.create({ url: `${base}?pending=1`, active: true });
    return;
  }

  const dest = fullUrl ? `${base}?url=${encodeURIComponent(fullUrl)}` : base;
  chrome.tabs.create({ url: dest, active: true });
};

chrome.action.onClicked.addListener(tab => {
  const url = tab?.url || '';

  if (/^https?:\/\/.+\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)(\?.*)?$/i.test(url)) {
    openEncoder(url, '', url);
  } else {
    openEncoder();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  const pageUrl = info.frameUrl || info.pageUrl || tab?.url || '';

  if (tab?.id) {
    try {
      const options = typeof info.frameId === 'number' ? { frameId: info.frameId } : undefined;
      const response = await chrome.tabs.sendMessage(tab.id, {
        type: 'GET_TARGET_IMAGE',
        srcUrl: info.srcUrl || '',
        fallbackLink: info.linkUrl || ''
      }, options);

      if (response?.url) {
        openEncoder(response.url, response.html || '', response.baseUrl || pageUrl, response.filename || '');
        return;
      }
    } catch {
    }
  }

  if (info.srcUrl) {
    openEncoder(info.srcUrl, '', pageUrl);
    return;
  }

  openEncoder();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'ENCODE_URL' && msg.url) {
    openEncoder(msg.url, '', msg.baseUrl || sender?.url || sender?.tab?.url || '', msg.filename || '');
    return;
  }

  if (msg?.type === 'FETCH_CORS_DATA_URL' && msg.url) {
    fetch(msg.url)
      .then(res => (res.ok ? res.blob() : null))
      .then(blob => {
        if (!blob) return sendResponse(null);
        const reader = new FileReader();
        reader.onload = () => sendResponse({ url: reader.result });
        reader.onerror = () => sendResponse(null);
        reader.readAsDataURL(blob);
      })
      .catch(() => sendResponse(null));
    return true; // Keeps message channel open for async sendResponse
  }
});
