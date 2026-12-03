// @ts-check
import { is32 } from '../chain/protocol.js';

export function orgAddressBook(config) {
  const key = `proofpass:addressbook:${config.chainId}:${config.registryAddress}`;
  const checked = (entries) => {
    if (!Array.isArray(entries) || entries.length > 200)
      throw new Error('通讯录最多支持 200 条机构记录。');
    return entries.map(({ id, name }) => {
      if (!is32(id) || typeof name !== 'string' || !name.trim() || name.length > 80)
        throw new Error('通讯录里的机构编号或别名无效。');
      return { id, name: name.trim() };
    });
  };
  const read = () => checked(JSON.parse(localStorage.getItem(key) || '[]'));
  return {
    read,
    merge(entries) {
      const merged = new Map(read().map((entry) => [entry.id, entry]));
      for (const item of checked(entries)) merged.set(item.id, item);
      localStorage.setItem(key, JSON.stringify(checked([...merged.values()])));
    },
  };
}
