(() => {
  'use strict';

  if (window.__b64EncoderLoaded) return;
  window.__b64EncoderLoaded = true;

  const isStandaloneImage = () => document.contentType?.startsWith('image/');
  let lastRightClickedTarget = null;
  let dragHint = null;
  let droppedOnSamePage = false;
  const externalSvgCache = new Map();

  const getEffectiveBase = () => {
    const base = document.baseURI;
    if (base && !base.startsWith('about:') && !base.startsWith('javascript:')) return base;
    return location.href;
  };

  const toAbsoluteUrl = rawUrl => {
    if (!rawUrl) return '';
    const trimmed = rawUrl.trim();
    if (/^(data:|blob:)/i.test(trimmed)) return trimmed;
    try {
      return new URL(trimmed, getEffectiveBase()).href;
    } catch {
      return trimmed;
    }
  };

  const getFilenameFromUrl = url => {
    try {
      return new URL(url).pathname.split('/').pop() || '';
    } catch {
      return '';
    }
  };

  const fetchInPageAsDataUrl = async url => {
    if (!url || url.startsWith('data:')) return null;
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob && blob.size) {
          return await new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve({
              url: reader.result,
              filename: getFilenameFromUrl(url)
            });
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });
        }
      }
    } catch {
      // Cross-origin CORS blocked in page context; fall back to extension background fetch
    }

    try {
      const bgRes = await chrome.runtime.sendMessage({ type: 'FETCH_CORS_DATA_URL', url });
      if (bgRes?.url) {
        return { url: bgRes.url, filename: getFilenameFromUrl(url) };
      }
    } catch {
    }

    return null;
  };

  const SVG_STYLE_PROPS = [
    'color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
    'stroke-opacity', 'opacity', 'stop-color', 'stop-opacity'
  ];

  const inlineSvgStyles = (origEl, cloneEl, fallbackStyleSource = null) => {
    const computed = origEl.isConnected ? getComputedStyle(origEl) : fallbackStyleSource;
    if (computed) {
      for (const prop of SVG_STYLE_PROPS) {
        const val = computed.getPropertyValue(prop);
        if (val) cloneEl.style.setProperty(prop, val);
      }
    }
    const origChildren = origEl.children;
    const cloneChildren = cloneEl.children;
    for (let i = 0; i < origChildren.length; i++) {
      if (cloneChildren[i]) inlineSvgStyles(origChildren[i], cloneChildren[i], fallbackStyleSource);
    }
  };

  const fetchExternalSvgDoc = async spriteUrl => {
    if (externalSvgCache.has(spriteUrl)) return externalSvgCache.get(spriteUrl);
    try {
      const res = await fetch(spriteUrl, { credentials: 'include' });
      if (!res.ok) return null;
      const text = await res.text();
      const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
      if (doc.querySelector('parsererror')) return null;
      // Keep at most 20 parsed sprite sheets in memory (FIFO eviction)
      if (externalSvgCache.size >= 20) {
        const oldestKey = externalSvgCache.keys().next().value;
        externalSvgCache.delete(oldestKey);
      }

      externalSvgCache.set(spriteUrl, doc);
      return doc;
    } catch {
      return null;
    }
  };

  const resolveSvgUses = async (origSvg, cloneSvg) => {
    const rootNode = origSvg.getRootNode();
    const origUses = [...origSvg.querySelectorAll('use')];
    const cloneUses = [...cloneSvg.querySelectorAll('use')];

    for (let i = 0; i < cloneUses.length; i++) {
      const useEl = cloneUses[i];
      const origUse = origUses[i] || useEl;
      const href = useEl.getAttribute('href') || useEl.getAttributeNS('http://www.w3.org/2000/svg', 'href');
      if (!href) continue;

      let target = null;
      let isExternal = false;

      if (href.startsWith('#')) {
        target = rootNode.querySelector?.(href) || document.getElementById(href.slice(1));
      } else if (href.includes('#')) {
        const [rawSpriteUrl, fragment] = href.split('#');
        const absSpriteUrl = toAbsoluteUrl(rawSpriteUrl);
        if (absSpriteUrl && fragment) {
          const extDoc = await fetchExternalSvgDoc(absSpriteUrl);
          if (extDoc) {
            target = extDoc.getElementById(fragment);
            isExternal = true;
          }
        }
      }

      if (!target) continue;

      const targetClone = target.cloneNode(true);
      const useComputed = origUse.isConnected ? getComputedStyle(origUse) : null;
      inlineSvgStyles(target, targetClone, isExternal ? useComputed : null);

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      for (const attr of useEl.attributes) {
        if (attr.name !== 'href' && attr.name !== 'xlink:href') {
          g.setAttribute(attr.name, attr.value);
        }
      }

      if (targetClone.tagName.toLowerCase() === 'symbol') {
        if (!cloneSvg.getAttribute('viewBox') && targetClone.getAttribute('viewBox')) {
          cloneSvg.setAttribute('viewBox', targetClone.getAttribute('viewBox'));
        }
        while (targetClone.firstChild) g.appendChild(targetClone.firstChild);
      } else {
        g.appendChild(targetClone);
      }
      useEl.replaceWith(g);
    }
  };

  const serializeSvg = async svgNode => {
    const untouchedHtml = svgNode.outerHTML;
    const clone = svgNode.cloneNode(true);
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    const rect = svgNode.getBoundingClientRect();
    if (!clone.getAttribute('width') && rect.width > 0) clone.setAttribute('width', Math.round(rect.width));
    if (!clone.getAttribute('height') && rect.height > 0) clone.setAttribute('height', Math.round(rect.height));

    inlineSvgStyles(svgNode, clone);
    await resolveSvgUses(svgNode, clone);

    const xml = new XMLSerializer().serializeToString(clone);
    return {
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`,
      html: untouchedHtml
    };
  };

  const serializeCanvas = canvasEl => {
    try {
      if (!canvasEl.width || !canvasEl.height) return null;
      return { url: canvasEl.toDataURL('image/png') };
    } catch {
      return null;
    }
  };

  const serializeLoadedImg = imgEl => {
    try {
      const w = imgEl.naturalWidth || imgEl.width;
      const h = imgEl.naturalHeight || imgEl.height;
      if (!w || !h) return null;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(imgEl, 0, 0, w, h);
      return { url: canvas.toDataURL('image/png') };
    } catch {
      return null;
    }
  };

  const parseCssUrls = cssValue => {
    if (!cssValue || cssValue === 'none' || !cssValue.includes('url(')) return [];
    const results = [];
    for (const m of cssValue.matchAll(/url\(\s*["']?(.*?)["']?\s*\)/g)) {
      const candidate = m[1]?.trim();
      if (candidate && !candidate.startsWith('about:')) {
        results.push(toAbsoluteUrl(candidate));
      }
    }
    return results;
  };

  const parseCssRgba = cssColor => {
    const m = cssColor?.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return {
      rgb: `rgb(${m[1]}, ${m[2]}, ${m[3]})`,
      alpha: m[4] !== undefined ? parseFloat(m[4]) : 1
    };
  };

  const bakeSvgMaskColor = async (dataUrl, cssColor, baseName) => {
    const parsedColor = parseCssRgba(cssColor);
    if (!parsedColor || parsedColor.alpha === 0) return null;

    const res = await fetch(dataUrl);
    const svgText = await res.text();
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl || doc.querySelector('parsererror')) return null;

    svgEl.setAttribute('fill', parsedColor.rgb);
    if (parsedColor.alpha < 1) {
      svgEl.setAttribute('fill-opacity', String(parsedColor.alpha));
    }

    for (const node of svgEl.querySelectorAll('[fill], [stroke]')) {
      const fill = node.getAttribute('fill');
      if (fill && fill !== 'none' && !fill.startsWith('url(')) {
        node.setAttribute('fill', parsedColor.rgb);
      }
      const stroke = node.getAttribute('stroke');
      if (stroke && stroke !== 'none' && !stroke.startsWith('url(')) {
        node.setAttribute('stroke', parsedColor.rgb);
      }
    }

    for (const node of svgEl.querySelectorAll('[style]')) {
      if (node.style.fill && node.style.fill !== 'none') {
        node.style.fill = parsedColor.rgb;
      }
      if (node.style.stroke && node.style.stroke !== 'none') {
        node.style.stroke = parsedColor.rgb;
      }
    }

    const xml = new XMLSerializer().serializeToString(svgEl);
    return {
      url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`,
      filename: `${baseName}.svg`,
      html: xml
    };
  };

  const renderCssImageLayer = async (el, pseudo, imgUrl, isMask = false) => {
    try {
      const style = pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const pseudoW = pseudo ? parseFloat(style.width) : 0;
      const pseudoH = pseudo ? parseFloat(style.height) : 0;
      const boxW = Math.round((Number.isFinite(pseudoW) && pseudoW > 0) ? pseudoW : rect.width);
      const boxH = Math.round((Number.isFinite(pseudoH) && pseudoH > 0) ? pseudoH : rect.height);

      const fetched = await fetchInPageAsDataUrl(imgUrl);
      if (!fetched?.url) return null;

      const baseName = getFilenameFromUrl(imgUrl).replace(/\.[^.]+$/, '') || (isMask ? 'masked-icon' : 'sprite-slice');

      if (isMask && fetched.url.startsWith('data:image/svg+xml')) {
        const maskColor = (style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent')
          ? style.backgroundColor
          : (style.color || 'rgb(0, 0, 0)');
        const bakedSvg = await bakeSvgMaskColor(fetched.url, maskColor, baseName);
        if (bakedSvg) return bakedSvg;
      }

      if (boxW < 2 || boxH < 2 || boxW > 1024 || boxH > 1024) return null;

      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = fetched.url;
      });

      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      if (!natW || !natH) return null;

      let renderW = natW;
      let renderH = natH;
      const sizeProp = isMask
        ? [style.maskSize, style.webkitMaskSize].find(v => v && v !== 'auto' && v !== 'auto auto')
        : style.backgroundSize;

      if (sizeProp === 'cover' || sizeProp === 'contain') {
        const scale = sizeProp === 'cover'
          ? Math.max(boxW / natW, boxH / natH)
          : Math.min(boxW / natW, boxH / natH);
        renderW = natW * scale;
        renderH = natH * scale;
      } else if (sizeProp && sizeProp !== 'auto' && sizeProp !== 'auto auto') {
        const [sw, sh] = sizeProp.split(/\s+/);
        const parseDim = (val, ref, nat, otherScale) => {
          if (!val || val === 'auto') return nat * (otherScale || 1);
          if (val.endsWith('%')) return (parseFloat(val) / 100) * ref;
          return parseFloat(val) || nat;
        };
        const explicitW = sw && sw !== 'auto' ? parseDim(sw, boxW, natW, 1) : null;
        const explicitH = sh && sh !== 'auto' ? parseDim(sh, boxH, natH, explicitW ? explicitW / natW : 1) : null;
        renderW = explicitW ?? natW * (explicitH ? explicitH / natH : 1);
        renderH = explicitH ?? natH * (explicitW ? explicitW / natW : 1);
      }

      const parsePos = (val, boxDim, imgDim) => {
        if (!val) return 0;
        if (val.endsWith('%')) return (boxDim - imgDim) * (parseFloat(val) / 100);
        return parseFloat(val) || 0;
      };
      const rawPos = isMask
        ? (style.maskPosition || style.webkitMaskPosition || '').split(/\s+/)
        : [style.backgroundPositionX, style.backgroundPositionY];

      const posX = parsePos(rawPos[0], boxW, renderW);
      const posY = parsePos(rawPos[1] ?? rawPos[0], boxH, renderH);

      const repeatRaw = isMask
        ? (style.maskRepeat || style.webkitMaskRepeat || 'no-repeat')
        : (style.backgroundRepeat || 'repeat');
      const [repX, repY = repX] = repeatRaw === 'repeat-x'
        ? ['repeat', 'no-repeat']
        : repeatRaw === 'repeat-y'
          ? ['no-repeat', 'repeat']
          : repeatRaw.split(/\s+/);

      const repeatsX = repX === 'repeat' && Math.round(renderW) < boxW - 1;
      const repeatsY = repY === 'repeat' && Math.round(renderH) < boxH - 1;
      const isCropped = posX !== 0 || posY !== 0 || Math.round(renderW) > boxW + 1 || Math.round(renderH) > boxH + 1;

      if (!isMask && !isCropped && !repeatsX && !repeatsY) return null;

      const canvas = document.createElement('canvas');
      canvas.width = boxW;
      canvas.height = boxH;
      const ctx = canvas.getContext('2d');

      const stepW = Math.max(1, renderW);
      const stepH = Math.max(1, renderH);
      const startX = repeatsX ? ((posX % stepW) - stepW) % stepW : posX;
      const startY = repeatsY ? ((posY % stepH) - stepH) % stepH : posY;
      const endX = repeatsX ? boxW : startX + stepW;
      const endY = repeatsY ? boxH : startY + stepH;

      for (let x = startX; x < endX; x += stepW) {
        for (let y = startY; y < endY; y += stepH) {
          ctx.drawImage(img, x, y, renderW, renderH);
        }
      }

      if (isMask) {
        const bgColor = style.backgroundColor;
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = (bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent')
          ? bgColor
          : (style.color || '#000000');
        ctx.fillRect(0, 0, boxW, boxH);
      }

      return {
        url: canvas.toDataURL('image/png'),
        filename: `${baseName}.png`
      };
    } catch {
      return null;
    }
  };

  const extractCssImageUrl = async (el, pseudo = null) => {
    const style = pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el);

    const bgUrls = parseCssUrls(style.backgroundImage || style.background);
    if (bgUrls.length) {
      return (await renderCssImageLayer(el, pseudo, bgUrls[0], false)) || { url: bgUrls[0] };
    }

    const maskCandidates = [
      style.maskImage,
      style.webkitMaskImage,
      style.mask,
      style.webkitMask,
      style.getPropertyValue('mask-image'),
      style.getPropertyValue('-webkit-mask-image'),
      style.getPropertyValue('mask'),
      style.getPropertyValue('-webkit-mask')
    ];

    for (const rawMask of maskCandidates) {
      const maskUrls = parseCssUrls(rawMask);
      if (maskUrls.length) {
        return (await renderCssImageLayer(el, pseudo, maskUrls[0], true)) || { url: maskUrls[0] };
      }
    }

    return null;
  };

  const decodeCssString = raw => {
    if (!raw || raw === 'none' || raw === 'normal' || raw === '""' || raw === '\'\'') return '';
    const unquoted = raw.replace(/^["']|["']$/g, '');
    return unquoted.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex, escapedChar) => {
      if (hex) {
        try {
          return String.fromCodePoint(parseInt(hex, 16));
        } catch {
          return '';
        }
      }
      return escapedChar || '';
    });
  };

  const ICON_FONT_RE = /(awesome|material|icon|glyph|icomoon|feather|ionicons|bootstrap|remix|tabler|lucide|heroicons|dashicons|wpforms|elusive|foundation|octicons|themify|linea|dripicons|entypo|et-line|simple-line|weather|crypto|typicons|devicons)/i;

  const renderGlyphText = async (text, style, el = null) => {
    const clean = text?.trim();
    if (!clean || [...clean].length > 24) return null;
    try {
      const fontSize = Math.max(12, parseFloat(style.fontSize) || 32);
      const fontWeight = style.fontWeight || 'normal';
      const fontStyle = style.fontStyle || 'normal';
      const fontFamily = style.fontFamily || 'sans-serif';
      const color = style.color && style.color !== 'rgba(0, 0, 0, 0)' ? style.color : '#000000';

      const fontSpec = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      if (document.fonts?.load) {
        await document.fonts.load(fontSpec, clean).catch(() => {});
      }

      const workSize = Math.ceil(fontSize * 3);
      const workCanvas = document.createElement('canvas');
      workCanvas.width = workSize;
      workCanvas.height = workSize;

      const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
      wCtx.font = fontSpec;
      wCtx.fillStyle = color;
      wCtx.textAlign = 'center';
      wCtx.textBaseline = 'middle';
      wCtx.fillText(clean, workSize / 2, workSize / 2);

      const { data, width, height } = wCtx.getImageData(0, 0, workCanvas.width, workCanvas.height);
      let minX = width, minY = height, maxX = -1, maxY = -1;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] > 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX < minX || maxY < minY) return null;

      const inkW = maxX - minX + 1;
      const inkH = maxY - minY + 1;

      const rect = el?.getBoundingClientRect?.();
      const hasBox = rect && rect.width >= 4 && rect.height >= 4 && rect.width <= fontSize * 3 && rect.height <= fontSize * 3;
      const outW = hasBox ? Math.max(inkW, Math.round(rect.width)) : inkW;
      const outH = hasBox ? Math.max(inkH, Math.round(rect.height)) : inkH;

      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = outH;

      const destX = Math.floor((outW - inkW) / 2);
      const destY = Math.floor((outH - inkH) / 2);
      outCanvas.getContext('2d').drawImage(
        workCanvas,
        minX, minY, inkW, inkH,
        destX, destY, inkW, inkH
      );

      return {
        url: outCanvas.toDataURL('image/png'),
        filename: `glyph-${Date.now()}.png`
      };
    } catch {
      return null;
    }
  };

  const EMOJI_CLUSTER_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

  const findTextNodesAtPoint = (el, x, y) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const hits = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      for (const r of rects) {
        if (x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4) {
          hits.push(node);
          break;
        }
      }
    }
    return hits;
  };

  const extractEmojiAtPoint = (x, y, el = null) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const textNodes = new Set();

    if (document.caretRangeFromPoint) {
      const caret = document.caretRangeFromPoint(x, y);
      const node = caret?.startContainer;
      if (node?.nodeType === Node.TEXT_NODE) {
        textNodes.add(node);
      } else if (node?.nodeType === Node.ELEMENT_NODE) {
        const child = node.childNodes[caret.startOffset] || node.childNodes[Math.max(0, caret.startOffset - 1)];
        if (child?.nodeType === Node.TEXT_NODE) textNodes.add(child);
        findTextNodesAtPoint(node, x, y).forEach(n => textNodes.add(n));
      }
    }

    if (el) {
      findTextNodesAtPoint(el, x, y).forEach(n => textNodes.add(n));
    }

    let closest = null;
    let closestDist = Infinity;

    for (const node of textNodes) {
      const text = node.textContent || '';
      EMOJI_CLUSTER_RE.lastIndex = 0;
      let match;

      while ((match = EMOJI_CLUSTER_RE.exec(text)) !== null) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rect = range.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;

        if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) {
          const parent = node.parentElement;
          return parent ? { text: match[0], style: getComputedStyle(parent), el: parent } : null;
        }

        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dist = Math.hypot(x - cx, y - cy);
        if (dist < closestDist && dist <= Math.max(rect.width, rect.height)) {
          closestDist = dist;
          const parent = node.parentElement;
          if (parent) closest = { text: match[0], style: getComputedStyle(parent), el: parent };
        }
      }
    }

    return closest;
  };

  const extractPseudoOrGlyph = async (el, x, y) => {
    if (!el || el.nodeType !== 1) return null;

    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(el, pseudo);
      const content = style.getPropertyValue('content');

      const contentUrls = parseCssUrls(content);
      if (contentUrls.length) return { url: contentUrls[0] };

      const cssImg = await extractCssImageUrl(el, pseudo);
      if (cssImg) return cssImg;

      const decoded = decodeCssString(content);
      if (decoded) {
        const rendered = await renderGlyphText(decoded, style, el);
        if (rendered) return rendered;
      }
    }

    if (el.children.length === 0) {
      const text = el.textContent?.trim();
      const style = getComputedStyle(el);
      const isIconFont = ICON_FONT_RE.test(style.fontFamily || '');
      const hasSymbolOrEmoji = text && /[\p{Extended_Pictographic}\p{Symbol}\p{Private_Use}]/u.test(text);

      if (text && ((isIconFont && text.length <= 24) || ([...text].length <= 6 && hasSymbolOrEmoji))) {
        const rendered = await renderGlyphText(text, style, el);
        if (rendered) return rendered;
      }
    }

    const caretEmoji = extractEmojiAtPoint(x, y, el);
    if (caretEmoji) {
      const rendered = await renderGlyphText(caretEmoji.text, caretEmoji.style, caretEmoji.el);
      if (rendered) return rendered;
    }

    return null;
  };

  const resolveDirectMedia = async el => {
    if (!el || el.nodeType !== 1) return null;

    if (el.tagName === 'IMG') {
      const attrSrc = el.getAttribute('src');
      const rawSrc = el.currentSrc || (attrSrc ? el.src : '') || el.dataset.src || el.dataset.lazySrc;
      if (!rawSrc) return null;
      const resolved = toAbsoluteUrl(rawSrc);
      if (resolved.startsWith('blob:')) {
        return serializeLoadedImg(el) || { url: resolved };
      }
      return { url: resolved };
    }
    if (el instanceof SVGElement) {
      const svgRoot = el.closest('svg');
      return svgRoot ? await serializeSvg(svgRoot) : null;
    }
    if (el.tagName === 'CANVAS') {
      return serializeCanvas(el);
    }
    return null;
  };

  const getDeepElementsFromPoint = (x, y) => {
    const seen = new Set();
    const walk = root => {
      if (!root?.elementsFromPoint) return;
      for (const el of root.elementsFromPoint(x, y)) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return [...seen];
  };

  const isInteractiveContainer = el => {
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'LABEL') return true;
    const role = el.getAttribute('role');
    return role === 'button' || role === 'link' || role === 'menuitem';
  };

  const extractImageTarget = async e => {
    if (isStandaloneImage()) return { url: location.href };

    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    const hasCoords = Number.isFinite(e.clientX) && Number.isFinite(e.clientY) && (e.clientX > 0 || e.clientY > 0);

    const candidates = new Set([
      ...(hasCoords ? getDeepElementsFromPoint(e.clientX, e.clientY) : []),
      ...path.filter(n => n?.nodeType === 1)
    ]);

    // Pass 1: Direct IMG, SVG (including external <use> sprites), or CANVAS
    for (const el of candidates) {
      const direct = await resolveDirectMedia(el);
      if (direct) return direct;
    }

    // Pass 2: CSS background-image or mask-image / -webkit-mask-image on elements
    for (const el of candidates) {
      const cssImg = await extractCssImageUrl(el);
      if (cssImg) return cssImg;
    }

    // Pass 3: Pseudo-elements (::before / ::after) & inline emoji / symbol glyphs directly under cursor
    for (const el of candidates) {
      const glyphMedia = await extractPseudoOrGlyph(el, e.clientX, e.clientY);
      if (glyphMedia) return glyphMedia;
    }

    // Pass 4: Fallback for buttons/links wrapping media (only if nothing was directly under the cursor)
    for (const el of path) {
      if (el?.nodeType !== 1 || !isInteractiveContainer(el)) continue;
      const root = el.shadowRoot || el;
      const fallbackEl = root.querySelector('img, svg, canvas');
      if (fallbackEl) {
        const media = await resolveDirectMedia(fallbackEl);
        if (media) return media;
      }
      for (const child of root.querySelectorAll('i, span')) {
        const pseudoMedia = await extractPseudoOrGlyph(child, e.clientX, e.clientY);
        if (pseudoMedia) return pseudoMedia;
      }
    }

    // Pass 5: Imagus hover-zoom popup fallback
    if (document.querySelector('imagus-popup, #imagus')) {
      const hoveredLink = document.querySelector('a:hover[href]');
      if (hoveredLink && /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)(\?.*)?$/i.test(hoveredLink.href)) {
        return { url: toAbsoluteUrl(hoveredLink.href) };
      }
    }

    return null;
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

  addEventListener('contextmenu', e => {
    lastRightClickedTarget = extractImageTarget(e).then(found => {
      if (!found && !e.target?.closest?.('imagus-popup, #imagus')) return null;
      return found;
    });
  }, true);

  addEventListener('dragstart', e => {
    if (!isStandaloneImage() || !e.dataTransfer) return;
    droppedOnSamePage = false;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/uri-list', location.href);
    e.dataTransfer.setData('text/plain', location.href);

    const img = document.querySelector('img');
    if (img) e.dataTransfer.setDragImage(img, img.width / 2, img.height / 2);

    const hint = getOrCreateDragHint();
    hint.style.left = `${e.clientX}px`;
    hint.style.top = `${e.clientY}px`;
    hint.style.display = 'block';
  });

  addEventListener('drag', e => {
    if (!dragHint || dragHint.style.display === 'none') return;
    dragHint.style.opacity = e.clientY <= 0 ? '0' : '1';
    if (e.clientX > 0 && e.clientY > 0) {
      dragHint.style.left = `${e.clientX}px`;
      dragHint.style.top = `${e.clientY}px`;
    }
  });

  addEventListener('dragover', e => {
    if (isStandaloneImage()) e.preventDefault();
  });

  addEventListener('drop', e => {
    hideDragHint();
    if (isStandaloneImage()) {
      e.preventDefault();
      droppedOnSamePage = true;
    }
  });

  addEventListener('dragend', () => {
    hideDragHint();
    if (isStandaloneImage() && droppedOnSamePage) {
      chrome.runtime.sendMessage({ type: 'ENCODE_URL', url: location.href, baseUrl: getEffectiveBase() });
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'GET_TARGET_IMAGE') return;

    (async () => {
      const baseUrl = getEffectiveBase();
      let target = isStandaloneImage()
        ? { url: location.href }
        : await Promise.resolve(lastRightClickedTarget);

      if (!target?.url && msg.srcUrl) {
        target = { url: toAbsoluteUrl(msg.srcUrl) };
      }
      if (!target?.url && msg.fallbackLink && /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)(\?.*)?$/i.test(msg.fallbackLink)) {
        target = { url: toAbsoluteUrl(msg.fallbackLink) };
      }
      if (!target?.url) {
        const input = prompt('Enter image URL to encode:')?.trim() || '';
        target = { url: input ? toAbsoluteUrl(input) : '' };
      }

      if (target?.url && !target.url.startsWith('data:')) {
        const inPageResult = await fetchInPageAsDataUrl(target.url);
        if (inPageResult?.url) {
          sendResponse({
            ...target,
            url: inPageResult.url,
            filename: target.filename || inPageResult.filename,
            baseUrl
          });
          return;
        }
      }

      sendResponse({ ...target, baseUrl });
    })();

    return true;
  });
})();
