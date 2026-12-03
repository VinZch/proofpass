// @ts-check
export function downloadJson(name, value) {
  const link = document.createElement('a');
  const json = JSON.stringify(
    value,
    (_, item) => (typeof item === 'bigint' ? String(item) : item),
    2,
  );
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fields(rows) {
  const list = document.createElement('dl');
  list.className = 'field-list';
  for (const [label, value] of rows) {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value ?? '—';
    list.append(term, description);
  }
  return list;
}

export function renderVerdict(target, result, rows, onNext) {
  const title = document.createElement('strong');
  title.textContent = {
    pass: '✓ 技术核验通过',
    warning: '! 技术核验需注意',
    fail: '× 技术核验未通过',
  }[result.verdict];
  const reason = document.createElement('p');
  reason.textContent = result.conclusion;
  const offchain = document.createElement('p');
  offchain.textContent = '链下事项（未验证）：持有人身份、学校审批。';
  target.dataset.verdict = result.verdict;
  target.replaceChildren(title, reason, fields(rows), offchain);
  if (onNext) {
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = '查看新版本';
    next.onclick = onNext;
    target.append(next);
  }
  target.setAttribute('aria-atomic', 'true');
}

export function renderDrafts(panel, drafts, open, query) {
  panel.replaceChildren();
  try {
    const entries = drafts.entries();
    panel.hidden = entries.length === 0;
    if (!entries.length) return;
    const heading = document.createElement('h2');
    const pending = entries.filter((entry) =>
      ['pending', 'submitting'].includes(entry.state),
    ).length;
    heading.textContent = pending ? `有 ${pending} 份待确认凭证` : '本机保存的凭证';
    const container = pending ? panel : document.createElement('details');
    if (pending) panel.append(heading);
    else {
      const summary = document.createElement('summary');
      summary.textContent = heading.textContent;
      container.append(summary);
      panel.append(container);
    }
    const list = document.createElement('ul');
    for (const entry of entries) {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = `${entry.pkg.payload.title} · ${
        {
          prepared: '草稿已保存',
          submitting: '待查询登记',
          pending: '待确认',
          failed: '执行失败',
          confirmed: '已登记',
        }[entry.state]
      }`;
      const inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.textContent = entry.txHash ? '查询交易' : '查询登记';
      inspect.onclick = () => query(entry);
      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = '下载';
      save.onclick = () => open(entry.pkg);
      row.append(name, inspect, save);
      list.append(row);
    }
    container.append(list);
  } catch {
    panel.hidden = false;
    panel.textContent = '本机存储不可用，无法恢复已保存的凭证。';
  }
}

export function confirmAction(title, message) {
  const dialog = document.createElement('dialog');
  const form = document.createElement('form');
  form.method = 'dialog';
  const heading = document.createElement('h2');
  heading.id = 'proofpass-dialog-title';
  heading.textContent = title;
  const body = document.createElement('p');
  body.textContent = message;
  const cancel = document.createElement('button');
  cancel.value = 'cancel';
  cancel.textContent = '取消';
  cancel.autofocus = true;
  const confirm = document.createElement('button');
  confirm.value = 'confirm';
  confirm.textContent = '确认';
  form.append(heading, body, cancel, confirm);
  dialog.append(form);
  dialog.setAttribute('aria-labelledby', heading.id);
  document.body.append(dialog);
  const trigger = document.activeElement;
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const accepted = dialog.returnValue === 'confirm';
        dialog.remove();
        if (trigger instanceof HTMLElement) trigger.focus();
        resolve(accepted);
      },
      { once: true },
    );
    dialog.showModal();
    cancel.focus();
  });
}

export function credentialDrop(target, onFile) {
  target.addEventListener('dragover', (event) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  });
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file) onFile(file);
  });
}

export function walletDiscovery() {
  const wallets = new Map();
  window.addEventListener('eip6963:announceProvider', (event) => {
    if (!(event instanceof CustomEvent)) return;
    const { detail } = event;
    if (typeof detail?.info?.name === 'string' && typeof detail.provider?.request === 'function')
      wallets.set(detail.provider, detail.info);
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  return async () => {
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    if (wallets.size <= 1) return wallets.keys().next().value ?? window.ethereum;
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', '选择钱包');
    let selected;
    for (const [provider, info] of wallets) {
      const button = document.createElement('button');
      if (/^data:image\/(?:png|jpeg|webp|svg\+xml)[;,]/i.test(info.icon)) {
        const icon = new Image(24, 24);
        icon.alt = '';
        icon.src = info.icon;
        button.append(icon);
      }
      button.append(info.name);
      button.onclick = () => {
        selected = provider;
        dialog.close();
      };
      dialog.append(button);
    }
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.onclick = () => dialog.close();
    dialog.append(cancel);
    const trigger = document.activeElement;
    document.body.append(dialog);
    return new Promise((resolve, reject) => {
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          if (trigger instanceof HTMLElement) trigger.focus();
          if (selected) resolve(selected);
          else reject(Object.assign(new Error('已取消钱包选择'), { code: 4001 }));
        },
        { once: true },
      );
      dialog.showModal();
    });
  };
}
