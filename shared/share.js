// @ts-check
/** @param {import('./types.js').CredentialPackage} pkg */
export function packageLink(pkg, href = location.href) {
  const bytes = new TextEncoder().encode(JSON.stringify({ payload: pkg.payload, salt: pkg.salt }));
  const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const url = new URL(href);
  url.hash = 'pkg=' + encoded;
  return url.href;
}

export function packageFromLink(href = location.href) {
  const encoded = new URL(href).hash.match(/^#pkg=([A-Za-z0-9_-]{1,18000})$/)?.[1];
  if (!encoded) throw new Error('分享链接缺少有效的凭证内容。');
  const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), (value) =>
    value.charCodeAt(0),
  );
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function requireSameWorkspace(value) {
  const url = new URL(value);
  if (
    url.origin !== location.origin ||
    url.pathname.replace(/index\.html$/, '') !== location.pathname.replace(/index\.html$/, '')
  )
    throw new Error('请使用当前工作台生成的核验链接。');
  return packageFromLink(url.href);
}

/** @param {import('./types.js').CredentialPackage} pkg */
export async function sharePackage(pkg) {
  const link = packageLink(pkg);
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', '分享核验链接');
  const warning = document.createElement('p');
  warning.textContent = '链接和二维码含有完整凭证内容及盐值，请只发给你授权的核验方。';
  const dataFields = document.createElement('p');
  dataFields.textContent = '所含字段：' + [...Object.keys(pkg.payload), 'salt'].join('、');
  const label = document.createElement('label');
  label.textContent = '核验链接';
  const input = document.createElement('input');
  input.readOnly = true;
  input.value = link;
  label.append(input);
  const copy = document.createElement('button');
  copy.textContent = '复制链接';
  const qr = document.createElement('div');
  copy.onclick = async () => {
    input.select();
    try {
      await navigator.clipboard.writeText(link);
      copy.textContent = '已复制链接';
    } catch {
      copy.textContent = '链接已选中，请手动复制';
    }
  };
  const close = document.createElement('button');
  close.textContent = '关闭';
  close.onclick = () => dialog.close();
  dialog.append(warning, dataFields, label, copy, qr, close);
  document.body.append(dialog);
  const trigger = document.activeElement;
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      if (trigger instanceof HTMLElement) trigger.focus();
    },
    { once: true },
  );
  dialog.showModal();
  try {
    const { default: qrcode } = await import('./vendor/qrcode.mjs');
    const code = qrcode(0, 'L');
    code.addData(link);
    code.make();
    const image = new Image();
    image.alt = '核验链接二维码';
    const pixels = Math.max(2, Math.floor(270 / (code.getModuleCount() + 8)));
    image.src = code.createDataURL(pixels, pixels * 4);
    qr.append(image);
  } catch {
    qr.textContent = '二维码暂不可用，可以复制核验链接。';
  }
}
