import transliterate from '@sindresorhus/transliterate';

// 本地改动 2026-11-08：保留汉字 / 假名 / 谚文，否则中文搜索词会被清空、搜出整个曲库
const ALPHANUMERIC_REGEX = /[^0-9a-z\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/gi;

export default function clearString(str: string) {
  return removeAccents(str).toLowerCase().normalize('NFKD').replace(ALPHANUMERIC_REGEX, '');
}
export function removeAccents(str: string) {
  return transliterate(str);
}
