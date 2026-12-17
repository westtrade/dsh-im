export const MAX_STYLE_ID = 'xmanrui-dsh-im-max-settings';

const CSS = String.raw`
.maxc-page { --ddt-accent: #6c4bf4; --ddt-accent-deep: #5538d8; --ddt-accent-wash: #f1eeff; }
.maxc-avatar { color: #fff; background: #6c4bf4; }
.maxc-avatar svg { display: block; }
.dim-logoMax { color: #fff; background: #6c4bf4; }
.dim-logoMax svg { width: 22px; height: 22px; }
`;

export function installMaxStyles() {
  if (typeof document === 'undefined') return () => {};
  const existing = document.querySelector(`style[data-plugin-css="${MAX_STYLE_ID}"]`);
  if (existing) return () => {};
  const style = document.createElement('style');
  style.dataset.plugin = '@xmanrui/dsh-im';
  style.dataset.pluginCss = MAX_STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
  return () => style.remove();
}
