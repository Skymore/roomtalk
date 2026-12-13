export const formatByteSize = (byteSize?: number, language?: string) => {
  if (typeof byteSize !== 'number' || !Number.isFinite(byteSize) || byteSize < 0) {
    return '';
  }

  const units = ['B', 'KB', 'MB', 'GB'];
  let value = byteSize;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${new Intl.NumberFormat(language || 'en', {
    maximumFractionDigits: value < 10 && unitIndex > 0 ? 1 : 0,
  }).format(value)} ${units[unitIndex]}`;
};
