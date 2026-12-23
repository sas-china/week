// Week — 浏览器端媒体地址与外部链接工具

/**
 * 判断路径能否直接作为 <img> 等媒体元素的 src。
 * 仅支持 data:、blob:、http(s): 与服务器档案的同源 /data/ 路径；
 * 本地磁盘绝对路径受浏览器沙箱限制无法读取。
 */
export function canDisplaySrc(path?: string | null): path is string {
  if (!path || typeof path !== 'string') return false;
  const trimmed = path.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    // 服务器档案的媒体会被改写为 /data/ 同源路径（见 serverViewer.loadServerProject）
    trimmed.startsWith('/data/')
  );
}

/** 将媒体路径转换为可直接在媒体标签中渲染的地址；浏览器无法访问的磁盘路径返回空字符串。 */
export function convertLocalSrc(path?: string | null): string {
  if (!path) return '';
  if (
    path.startsWith('data:') ||
    path.startsWith('blob:') ||
    path.startsWith('http://') ||
    path.startsWith('https://') ||
    // 服务器档案的媒体会被改写为 /data/ 同源路径（见 serverViewer.loadServerProject）
    path.startsWith('/data/')
  ) {
    return path;
  }
  return '';
}

/** 在新标签页打开外部链接。 */
export function openUrl(url: string): void {
  window.open(url, '_blank');
}
