(() => {
  'use strict';

  let dragCounter = 0;
  const originalFiles = new Map();
  const seenHashes = new Set();
  const seenUrls = new Set();

  const label = document.getElementById('max-dim');
  const select = document.getElementById('max-dim-select');
  const results = document.getElementById('results');
  const chooseFiles = document.getElementById('choose-files');
  const clearAll = document.getElementById('clear-all');
  const filePicker = document.getElementById('file-picker');
  const slider = document.getElementById('compression-slider');
  const sliderLabel = document.getElementById('compression-label');
  const maxDimSelect = document.getElementById('max-dim-select');

  const hashBuffer = async buffer => {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  };

  label.addEventListener('click', e => {
    if (e.target === select) return;
    e.preventDefault();
    try {
      select.focus();
      select.showPicker();
    } catch {
      select.focus();
    }
  });

  const dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open('b64-encoder-db', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('items', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const dbOp = (mode, fn) => dbPromise.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('items', mode);
    const res = fn(tx.objectStore('items'));
    tx.oncomplete = () => resolve(res?.result);
    tx.onerror = () => reject(tx.error);
    if (mode === 'readwrite' && typeof tx.commit === 'function') {
      tx.commit();
    }
  }));

  const dbSaveItem = item => dbOp('readwrite', s => s.put(item));
  const dbDeleteItem = id => dbOp('readwrite', s => s.delete(id));
  const dbClearItems = () => dbOp('readwrite', s => s.clear());
  const dbGetAllItems = () => dbOp('readonly', s => s.getAll());

  const syncSliderUI = save => {
    const val = parseInt(slider.value, 10);
    sliderLabel.textContent = val === 0 ? '0% (Lossless)' : `${val}% (Lossy)`;
    if (save && localStorage) {
      localStorage.setItem('slider-compression', val);
    }
  };

  if (localStorage && localStorage.getItem('slider-compression') !== null) {
    slider.value = localStorage.getItem('slider-compression');
  }

  syncSliderUI(false);

  if (localStorage && localStorage.getItem('slider-max-dim') !== null) {
    maxDimSelect.value = localStorage.getItem('slider-max-dim');
  }

  maxDimSelect.addEventListener('change', () => {
    if (localStorage) localStorage.setItem('slider-max-dim', maxDimSelect.value);
    reprocessAllItems();
  });

  slider.addEventListener('input', () => syncSliderUI(true));

  slider.addEventListener('change', () => {
    syncSliderUI(true);
    reprocessAllItems();
  });

  addEventListener('pageshow', () => syncSliderUI(false));

  addEventListener('dragenter', e => {
    e.preventDefault();
    dragCounter++;
    document.body.classList.add('dragging');
  });

  addEventListener('dragover', e => e.preventDefault());

  addEventListener('dragleave', e => {
    e.preventDefault();
    if (--dragCounter <= 0) {
      dragCounter = 0;
      document.body.classList.remove('dragging');
    }
  });

  addEventListener('drop', e => {
    e.preventDefault();
    dragCounter = 0;
    document.body.classList.remove('dragging');

    if (e.dataTransfer?.files?.length) {
      processFiles(e.dataTransfer.files);
      return;
    }

    const uriList = e.dataTransfer?.getData('text/uri-list');
    const plainText = e.dataTransfer?.getData('text/plain');
    let rawUrl = (uriList || plainText || '')
      .split(/\r?\n/)
      .find(line => line.trim() && !line.startsWith('#'))
      ?.trim();

    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      const html = e.dataTransfer?.getData('text/html');
      if (html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const img = doc.querySelector('img');
        const imgSrc = img?.getAttribute('src');

        if (imgSrc) {
          const baseHref = doc.querySelector('base')?.getAttribute('href') ||
            [uriList, plainText, rawUrl].find(u => u && /^https?:\/\//i.test(u.trim()))?.trim();
          try {
            rawUrl = baseHref ? new URL(imgSrc, baseHref).href : imgSrc;
          } catch {
            rawUrl = imgSrc;
          }
        }
      }
    }

    if (rawUrl && (/^https?:\/\/\S+/i.test(rawUrl) || /^data:/i.test(rawUrl))) {
      fetchUrlToFile(rawUrl);
    }
  });

  const stripPngMetadata = bytes => {
    const stripTypes = ['iCCP', 'eXIf', 'tEXt', 'zTXt', 'iTXt', 'pHYs', 'tIME'];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [bytes.slice(0, 8)];
    let offset = 8;

    while (offset + 12 <= bytes.length) {
      const len = view.getUint32(offset, false);
      const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8));
      const totalChunkLen = 12 + len;
      if (offset + totalChunkLen > bytes.length) break;
      if (!stripTypes.includes(type)) chunks.push(bytes.slice(offset, offset + totalChunkLen));
      offset += totalChunkLen;
      if (type === 'IEND') break;
    }

    const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
    let pos = 0;
    chunks.forEach(c => { out.set(c, pos); pos += c.length; });
    return out;
  };

  const getOutputFilename = (originalName, dataUri) => {
    const match = dataUri.match(/^data:image\/([a-zA-Z0-9+.-]+);/);
    if (!match) return originalName;
    let ext = match[1].replace(/\+xml$/i, '');
    if (ext === 'jpeg') ext = 'jpg';
    return `${originalName.replace(/\.[^/.]+$/, '')}.${ext}`;
  };

  const getDownloadFormatLabel = dataUri => {
    if (dataUri.startsWith('data:image/svg+xml')) return 'PNG';
    const match = dataUri.match(/^data:image\/([a-zA-Z0-9+.-]+);/);
    if (!match) return 'File';
    const ext = match[1].replace(/\+xml$/i, '').toUpperCase();
    return ext === 'JPEG' ? 'JPG' : ext;
  };

  const encodeBytes = (bytes, mime) => {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return `data:${mime};base64,${btoa(bin)}`;
  };

  const minifySvg = raw => {
    const referencedIds = new Set();
    const refRegex = /(?:url\(#|href=["']#)([^"')]+)/g;
    let match;
    while ((match = refRegex.exec(raw)) !== null) {
      referencedIds.add(match[1]);
    }

    let cleaned = raw
      .replace(/<\?xml[\s\S]*?\?>/gi, '')
      .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(metadata|title|desc)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/\s+(?:xmlns:(?:inkscape|sodipodi|xlink|dc|cc|rdf)|inkscape:[a-z0-9-]+|sodipodi:[a-z0-9-]+|data-name)="[^"]*"/gi, '')
      .replace(/\s+id="([^"]*)"/gi, (fullMatch, idVal) => (
        referencedIds.has(idVal) ? fullMatch : ''
      ))
      .replace(/\s+/g, ' ')
      .replace(/>\s+</g, '><')
      .replace(/\s+\/>/g, '/>')
      .trim();

    if (!/<svg\b[^>]*\bxmlns=/i.test(cleaned)) {
      cleaned = cleaned.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }

    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(cleaned)))}`;
  };

  const processImage = (file, compressionLevel) => new Promise((resolve, reject) => {
    const isLossless = compressionLevel === 0;
    const isSvg = file.type === 'image/svg+xml' || file.name?.toLowerCase().endsWith('.svg');

    const getOriginalFallback = () => {
      if (isSvg) {
        return file.text().then(minifySvg);
      }
      if (file.type === 'image/png') {
        return file.arrayBuffer().then(origBuf => {
          const stripped = stripPngMetadata(new Uint8Array(origBuf));
          return encodeBytes(stripped, 'image/png');
        });
      }
      return new Promise((res, rej) => {
        const reader = new FileReader();
        reader.onload = e => res(e.target.result);
        reader.onerror = rej;
        reader.readAsDataURL(file);
      });
    };

    if (isLossless && !isSvg) {
      getOriginalFallback().then(resolve).catch(reject);
      return;
    }

    const mimeType = isLossless ? 'image/png' : 'image/webp';
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = parseInt(maxDimSelect.value, 10);
        const width = img.naturalWidth || img.width || 512;
        const height = img.naturalHeight || img.height || 512;
        const scale = maxDim === 0 ? 1 : Math.min(1, maxDim / Math.max(width, height));

        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);

        const quality = Math.max(0.05, 1 - compressionLevel / 100);
        canvas.toBlob(async blob => {
          const buf = await blob.arrayBuffer();
          let bytes = new Uint8Array(buf);
          if (bytes.length > 20) {
            const str = String.fromCharCode(...bytes.slice(0, 40));
            const iccpIdx = str.indexOf('ICCP');
            if (iccpIdx !== -1) {
              const view = new DataView(buf);
              const chunkSize = view.getUint32(iccpIdx + 4, true);
              const totalRemove = 8 + chunkSize + chunkSize % 2;
              const cleaned = new Uint8Array(bytes.length - totalRemove);
              cleaned.set(bytes.slice(0, iccpIdx), 0);
              cleaned.set(bytes.slice(iccpIdx + totalRemove), iccpIdx);
              new DataView(cleaned.buffer).setUint32(4, cleaned.length - 8, true);
              if (String.fromCharCode(...cleaned.slice(12, 16)) === 'VP8X') cleaned[20] &= ~0x20;
              bytes = cleaned;
            }
          }

          const rasterUri = encodeBytes(bytes, mimeType);

          if (isLossless && isSvg) {
            resolve(rasterUri);
            return;
          }

          if (scale === 1) {
            const fallbackUri = await getOriginalFallback();
            if (rasterUri.length >= fallbackUri.length) {
              resolve(fallbackUri);
              return;
            }
          }

          resolve(rasterUri);
        }, mimeType, quality);
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const formatHeaderSize = finalLen => {
    const finalKb = Math.round(finalLen / 1024 * 10) / 10;
    return `${finalKb} KB`;
  };

  const syncCardFooter = (footerEl, finalLen, originalLen, isSvgUri) => {
    const parts = [];
    const isLarge = finalLen > 100 * 1024;

    if (isSvgUri) {
      parts.push('Vector SVG — already at smallest size (lossy compression skipped)');
    } else if (originalLen && originalLen > 0) {
      const savedBytes = originalLen - finalLen;
      const savedKb = Math.round(Math.abs(savedBytes) / 1024 * 10) / 10;
      const pct = Math.round(Math.abs(savedBytes) / originalLen * 100);
      if (savedBytes > 0) parts.push(`Saved ${savedKb} KB (${pct}%) vs. original`);
      else if (savedBytes < 0) parts.push(`+${savedKb} KB larger (${pct}%) vs. original`);
      else parts.push('0 KB saved vs. original');
    }

    if (isLarge) {
      parts.push('Large Data URI (>100 KB) — consider hosting as a separate file');
    }

    footerEl.textContent = parts.join(' · ');
    footerEl.classList.toggle('compression-skipped', isSvgUri);
    footerEl.classList.toggle('large-warning', isLarge);
  };

  const reprocessAllItems = async () => {
    const compressionLevel = parseInt(slider.value, 10);
    const cards = [...results.querySelectorAll('.item')];

    for (const card of cards) {
      const id = card.dataset.itemId;
      const origFile = originalFiles.get(id);
      if (!origFile || !origFile.type.startsWith('image/')) continue;

      try {
        const newDataUri = await processImage(origFile, compressionLevel);
        if (!card.isConnected) continue;
        const origLen = parseInt(card.dataset.origLen, 10);
        const filename = card.dataset.filename;
        const ts = parseInt(card.dataset.ts, 10);
        const rawHtml = card.dataset.rawHtml || '';
        const hash = card.dataset.hash || '';
        const sourceUrl = card.dataset.sourceUrl || '';
        const isSvgUri = newDataUri.startsWith('data:image/svg+xml');

        card.querySelector('textarea').value = newDataUri;
        const img = card.querySelector('.item-title img');
        if (img) img.src = newDataUri;
        const titleSpan = card.querySelector('.item-title span');
        if (titleSpan) {
          titleSpan.textContent = `${filename} (${formatHeaderSize(newDataUri.length)})`;
        }
        const downloadBtn = card.querySelector('.download-button');
        if (downloadBtn) {
          downloadBtn.title = `Download ${getDownloadFormatLabel(newDataUri)}`;
        }
        const footerEl = card.querySelector('.item-footer');
        if (footerEl) {
          syncCardFooter(footerEl, newDataUri.length, origLen, isSvgUri);
        }

        dbSaveItem({
          id,
          filename,
          uri: newDataUri,
          orig: origLen,
          ts,
          file: origFile,
          html: rawHtml,
          hash,
          sourceUrl
        });
      } catch (err) {
        console.warn('Live re-encode failed:', err);
      }
    }
  };

  const bumpDuplicateCard = ({ url = '', hash = '' }) => {
    const cards = [...results.querySelectorAll('.item')];
    const match = cards.find(
      c => (hash && c.dataset.hash === hash) || (url && c.dataset.sourceUrl === url)
    );
    if (!match) return false;

    const newTs = Date.now();
    match.dataset.ts = newTs;
    insertCardOrdered(match, results);

    const id = match.dataset.itemId;
    const origFile = originalFiles.get(id);
    dbSaveItem({
      id,
      filename: match.dataset.filename,
      uri: match.querySelector('textarea').value,
      orig: parseInt(match.dataset.origLen, 10) || 0,
      ts: newTs,
      file: origFile || null,
      html: match.dataset.rawHtml || '',
      hash: match.dataset.hash || '',
      sourceUrl: match.dataset.sourceUrl || ''
    });

    match.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    match.animate(
      [
        { borderColor: 'hsl(180, 85%, 62%)', boxShadow: '0 0 0 3px hsla(180, 85%, 62%, 0.45)', offset: 0 },
        { borderColor: 'hsl(180, 85%, 62%)', boxShadow: '0 0 0 3px hsla(180, 85%, 62%, 0.45)', offset: 0.4 },
        { borderColor: 'hsl(196, 42%, 20%)', boxShadow: 'none', offset: 1 }
      ],
      { duration: 1800, easing: 'ease-out' }
    );
    return true;
  };

  const processFiles = async fileList => {
    const compressionLevel = parseInt(slider.value, 10);
    const MAX_INPUT_BYTES = 10 * 1024 * 1024;

    for (const file of [...fileList]) {
      if (file.size > MAX_INPUT_BYTES) {
        alert(`Skipped "${file.name}" (${Math.round(file.size / 1024 / 1024)} MB). Maximum file size is 10 MB.`);
        continue;
      }

      const buf = await file.arrayBuffer();
      const fileHash = await hashBuffer(buf);
      if (seenHashes.has(fileHash)) {
        if (file._sourceUrl) seenUrls.add(file._sourceUrl);
        bumpDuplicateCard({ hash: fileHash, url: file._sourceUrl || '' });
        continue;
      }

      const originalB64Length = Math.ceil(file.size / 3) * 4 + `data:${file.type || 'application/octet-stream'};base64,`.length;
      let rawHtml = file._rawHtml || '';
      if (!rawHtml && file.type === 'image/svg+xml') {
        try { rawHtml = await file.text(); } catch {}
      }

      if (file.type.startsWith('image/')) {
        try {
          const dataUri = await processImage(file, compressionLevel);
          const existingUriCard = [...results.querySelectorAll('.item')].find(
            c => c.querySelector('textarea')?.value === dataUri
          );
          if (existingUriCard) {
            seenHashes.add(fileHash);
            if (file._sourceUrl) seenUrls.add(file._sourceUrl);
            bumpDuplicateCard({ hash: existingUriCard.dataset.hash, url: existingUriCard.dataset.sourceUrl });
            continue;
          }
          addItemCard({
            filename: file.name,
            dataUri,
            originalLen: originalB64Length,
            rawFile: file,
            rawHtml,
            hash: fileHash,
            sourceUrl: file._sourceUrl || ''
          });
          continue;
        } catch (err) {
          console.warn('Image processing skipped (falling back to raw Data URI):', err);
        }
      }

      const reader = new FileReader();
      reader.onload = event => addItemCard({
        filename: file.name,
        dataUri: event.target.result,
        originalLen: originalB64Length,
        rawFile: file,
        rawHtml,
        hash: fileHash,
        sourceUrl: file._sourceUrl || ''
      });
      reader.readAsDataURL(file);
    }
  };

  addEventListener('paste', e => {
    if (['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName)) return;
    const items = e.clipboardData?.items;
    if (!items) return;

    const files = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          const ext = file.type.split('/')[1] || 'png';
          const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}.${ext}`;
          files.push(new File([file], name, { type: file.type }));
        }
      }
    }

    if (files.length > 0) {
      e.preventDefault();
      processFiles(files);
      return;
    }

    const pastedText = e.clipboardData.getData('text')?.trim();
    if (pastedText && /^https?:\/\/\S+/i.test(pastedText)) {
      e.preventDefault();
      fetchUrlToFile(pastedText);
    }
  });

  const copySvg = '<svg width="24" height="24" clip-rule="evenodd" fill="currentColor" fill-rule="evenodd" stroke-linejoin="round" stroke-miterlimit="2" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="m6 18h-3c-.48 0-1-.379-1-1v-14c0-.481.38-1 1-1h14c.621 0 1 .522 1 1v3h3c.621 0 1 .522 1 1v14c0 .621-.522 1-1 1h-14c-.48 0-1-.379-1-1zm1.5-10.5v13h13v-13zm9-1.5v-2.5h-13v13h2.5v-9.5c0-.481.38-1 1-1z" fill-rule="nonzero"></path></svg>';
  const downloadSvg = '<svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"></path><path d="M7.25 7.689V2a.75.75 0 0 1 1.5 0v5.689l1.97-1.969a.749.749 0 1 1 1.06 1.06l-3.25 3.25a.749.749 0 0 1-1.06 0L4.22 6.78a.749.749 0 1 1 1.06-1.06l1.97 1.969Z"></path></svg>';

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    children.forEach(child => node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };

  const showCopyTooltip = (wrapper, text) => {
    let tip = wrapper.querySelector('.copy-tooltip');
    if (!tip) {
      tip = el('div', { className: 'copy-tooltip', textContent: text });
      wrapper.appendChild(tip);
    } else {
      tip.textContent = text;
    }
    clearTimeout(tip._hideTimer);
    tip.classList.add('show');
    tip._hideTimer = setTimeout(() => tip.classList.remove('show'), 1200);
  };

  const createCardElement = ({ filename, dataUri, originalLen, savedRecord = null, rawFile = null, rawHtml = '', hash = '', sourceUrl = '' }) => {
    const itemId = savedRecord?.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const itemTs = savedRecord?.ts || Date.now();
    const sourceFile = savedRecord?.file || rawFile;
    const htmlContent = savedRecord?.html ?? rawHtml;
    const itemHash = savedRecord?.hash || hash;
    const itemUrl = savedRecord?.sourceUrl || sourceUrl;
    const isSvgUri = dataUri.startsWith('data:image/svg+xml');

    if (sourceFile) originalFiles.set(itemId, sourceFile);
    if (itemHash) seenHashes.add(itemHash);
    if (itemUrl) seenUrls.add(itemUrl);

    const ta = el('textarea', { value: dataUri, onclick: () => ta.select() });
    const textSpan = el('span', { textContent: `${filename} (${formatHeaderSize(dataUri.length)})` });

    const titleChildren = [];
    if (/^data:image/.test(dataUri)) titleChildren.push(el('img', { src: dataUri }));
    titleChildren.push(textSpan);
    const titleEl = el('div', { className: 'item-title' }, ...titleChildren);

    const copyWrap = el('span', { className: 'copy-wrap' });
    copyWrap.appendChild(el('button', {
      innerHTML: copySvg,
      title: 'Copy Data URI',
      className: 'copy-button',
      onclick: () => { ta.select(); navigator.clipboard?.writeText(ta.value); showCopyTooltip(copyWrap, 'Copied!'); }
    }));

    const copyCSSWrap = el('span', { className: 'copy-wrap' });
    copyCSSWrap.appendChild(el('button', {
      innerHTML: `${copySvg} CSS`,
      title: 'Copy as CSS background-image',
      className: 'copy-css-button',
      onclick: () => {
        navigator.clipboard?.writeText(`background-image: url("${ta.value}");`);
        showCopyTooltip(copyCSSWrap, 'CSS Copied!');
      }
    }));

    const actionButtons = [copyWrap, copyCSSWrap];
    if (htmlContent) {
      const copyHTMLWrap = el('span', { className: 'copy-wrap' });
      copyHTMLWrap.appendChild(el('button', {
        innerHTML: `${copySvg} HTML`,
        title: 'Copy inline SVG HTML',
        className: 'copy-html-button',
        onclick: () => { navigator.clipboard?.writeText(htmlContent); showCopyTooltip(copyHTMLWrap, 'HTML Copied!'); }
      }));
      actionButtons.push(copyHTMLWrap);
    }
    const downloadBtn = el('button', {
      innerHTML: downloadSvg,
      title: `Download ${getDownloadFormatLabel(dataUri)}`,
      className: 'download-button',
      onclick: async () => {
        const currentUri = ta.value;
        const pngName = `${filename.replace(/\.[^/.]+$/, '')}.png`;

        if (!currentUri.startsWith('data:image/svg+xml')) {
          const link = el('a', { href: currentUri, download: getOutputFilename(filename, currentUri) });
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          return;
        }

        const img = new Image();
        img.onload = () => {
          const maxDim = parseInt(maxDimSelect.value, 10);
          const w = img.naturalWidth || 128;
          const h = img.naturalHeight || 128;
          const scale = maxDim === 0 ? 1 : Math.min(1, maxDim / Math.max(w, h));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);

          const link = el('a', { href: canvas.toDataURL('image/png'), download: pngName });
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        };
        img.src = currentUri;
      }
    });

    const removeBtn = el('button', {
      className: 'remove',
      innerHTML: '✖',
      title: 'Remove item',
      onclick: () => {
        originalFiles.delete(itemId);
        if (itemHash) seenHashes.delete(itemHash);
        if (itemUrl) seenUrls.delete(itemUrl);
        dbDeleteItem(itemId);
        results.removeChild(div);
      }
    });

    actionButtons.push(downloadBtn, removeBtn);

    const footerEl = el('div', { className: 'item-footer' });
    syncCardFooter(footerEl, dataUri.length, originalLen, isSvgUri);

    const div = el('div', { className: 'item' },
      el('div', { className: 'item-header' }, titleEl, el('div', { className: 'item-actions' }, ...actionButtons)),
      ta,
      footerEl
    );
    div.dataset.itemId = itemId;
    div.dataset.filename = filename;
    div.dataset.origLen = originalLen || 0;
    div.dataset.ts = itemTs;
    div.dataset.rawHtml = htmlContent;
    div.dataset.hash = itemHash;
    div.dataset.sourceUrl = itemUrl;

    if (!savedRecord) {
      dbSaveItem({
        id: itemId,
        filename,
        uri: dataUri,
        orig: originalLen || 0,
        ts: itemTs,
        file: sourceFile,
        html: htmlContent,
        hash: itemHash,
        sourceUrl: itemUrl
      });
    }
    return div;
  };

  const insertCardOrdered = (card, targetContainer = results) => {
    const cardTs = Number(card.dataset.ts || 0);
    const insertBeforeNode = [...targetContainer.children].find(
      child => Number(child.dataset.ts || 0) <= cardTs
    );
    if (insertBeforeNode) targetContainer.insertBefore(card, insertBeforeNode);
    else targetContainer.appendChild(card);
  };

  const addItemCard = opts => {
    if (!opts.savedRecord && opts.hash && seenHashes.has(opts.hash)) return;
    const card = createCardElement(opts);
    insertCardOrdered(card, results);
  };

  dbGetAllItems().then(items => {
    if (!items?.length) return;
    const fragment = document.createDocumentFragment();
    items
      .sort((a, b) => b.ts - a.ts)
      .forEach(item => {
        if (item.hash && seenHashes.has(item.hash)) return;
        const card = createCardElement({
          filename: item.filename,
          dataUri: item.uri,
          originalLen: item.orig,
          savedRecord: item
        });
        fragment.appendChild(card);
      });

    [...fragment.children].forEach(card => insertCardOrdered(card, results));
  }).catch(err => console.warn('IndexedDB restore skipped:', err));

  filePicker.onchange = () => {
    processFiles(filePicker.files);
    filePicker.value = '';
  };

  chooseFiles.onclick = () => filePicker.click();

  clearAll.onclick = () => {
    dbClearItems();
    originalFiles.clear();
    seenHashes.clear();
    seenUrls.clear();
    if (localStorage) {
      localStorage.removeItem('slider-compression');
      localStorage.removeItem('slider-max-dim');
    }
    results.innerHTML = '';
    slider.value = 50;
    maxDimSelect.value = '2048';
    syncSliderUI(false);
  };

  const fetchUrlToFile = async (url, rawHtml = '', suggestedName = '') => {
    const cleanUrl = url.trim();
    if (seenUrls.has(cleanUrl)) {
      bumpDuplicateCard({ url: cleanUrl });
      return;
    }
    try {
      if (cleanUrl.startsWith('data:image/svg+xml')) {
        const res = await fetch(cleanUrl);
        const blob = await res.blob();
        const file = new File([blob], suggestedName || `inline-svg-${Date.now()}.svg`, { type: 'image/svg+xml' });
        file._rawHtml = rawHtml;
        file._sourceUrl = cleanUrl;
        processFiles([file]);
        return;
      }
      const res = await fetch(cleanUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const rawName = suggestedName || (cleanUrl.startsWith('data:') ? `encoded-${Date.now()}.png` : new URL(cleanUrl).pathname.split('/').pop()) || 'remote-image.png';
      const file = new File([blob], rawName, { type: blob.type || 'image/png' });
      file._rawHtml = rawHtml;
      file._sourceUrl = cleanUrl;
      processFiles([file]);
    } catch (err) {
      alert(
        `Could not fetch image URL (${err.message}).\n\n` +
        `The host site may be blocking external requests (CORS / hotlink protection). ` +
        `Right-click the image → "Copy image", then paste (Ctrl+V) directly onto this page.`
      );
      console.warn('Extension URL fetch failed:', err);
    }
  };

  const ingestIncomingItems = async items => {
    for (const item of items) {
      if (item?.url) {
        await fetchUrlToFile(item.url, item.html || '', item.filename || '');
      }
    }
  };

  const params = new URLSearchParams(location.search);
  const autoUrl = params.get('url');
  const isPending = params.get('pending');

  if (autoUrl || isPending) {
    history.replaceState({}, '', location.pathname);
    if (autoUrl) {
      fetchUrlToFile(autoUrl);
    } else if (isPending) {
      chrome.storage.local.get(['pendingItems', 'pendingData'], ({ pendingItems, pendingData }) => {
        if (Array.isArray(pendingItems) && pendingItems.length) {
          chrome.storage.local.remove('pendingItems');
          ingestIncomingItems(pendingItems);
        } else if (pendingData?.url) {
          chrome.storage.local.remove('pendingData');
          fetchUrlToFile(pendingData.url, pendingData.html || '', pendingData.filename || '');
        }
      });
    }
  }

  chrome.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'ADD_IMAGES' && Array.isArray(msg.items)) {
      ingestIncomingItems(msg.items);
      sendResponse({ ok: true });
    } else if (msg?.type === 'ADD_IMAGE' && msg.url) {
      fetchUrlToFile(msg.url, msg.html || '', msg.filename || '');
      sendResponse({ ok: true });
    }
  });
})();
