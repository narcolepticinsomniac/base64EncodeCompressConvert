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

const openEncoderBatch = async (rawItems = [], pageUrl = '') => {
  const base = chrome.runtime.getURL('encoder.html');

  const items = rawItems
    .map(item => ({
      url: resolveUrl(item.url, item.baseUrl || pageUrl),
      html: item.html || '',
      filename: item.filename || ''
    }))
    .filter(item => item.url);

  const allTabs = await chrome.tabs.query({});
  const existingTabs = allTabs.filter(t => t.url?.startsWith(base));

  if (existingTabs.length > 0) {
    const targetTab = existingTabs[0];
    await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
    await chrome.tabs.update(targetTab.id, { active: true });

    if (items.length > 0) {
      try {
        const ack = await chrome.tabs.sendMessage(targetTab.id, {
          type: 'ADD_IMAGES',
          items
        });
        if (!ack?.ok) throw new Error('No ACK');
      } catch {
        await chrome.storage.local.set({ pendingItems: items });
        if (targetTab.url === `${base}?pending=1`) {
          await chrome.tabs.reload(targetTab.id);
        } else {
          await chrome.tabs.update(targetTab.id, { url: `${base}?pending=1` });
        }
      }
    }
    return;
  }

  if (items.length === 0) {
    chrome.tabs.create({ url: base, active: true });
    return;
  }

  if (items.length === 1 && !items[0].url.startsWith('data:') && !items[0].html && !items[0].filename) {
    chrome.tabs.create({ url: `${base}?url=${encodeURIComponent(items[0].url)}`, active: true });
    return;
  }

  await chrome.storage.local.set({ pendingItems: items });
  chrome.tabs.create({ url: `${base}?pending=1`, active: true });
};

const openEncoder = (imageUrl = '', rawHtml = '', pageUrl = '', filename = '') =>
  openEncoderBatch(imageUrl ? [{ url: imageUrl, html: rawHtml, filename }] : [], pageUrl);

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

      if (response?.items?.length) {
        await openEncoderBatch(response.items, response.baseUrl || pageUrl);
        return;
      }

      if (response?.url) {
        await openEncoder(response.url, response.html || '', response.baseUrl || pageUrl, response.filename || '');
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
