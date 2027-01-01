const web = 'node_modules/@deepseek-ai/dsh-web-frontend/dist/';
export const theme = '#193732';

// The pinned manifest already has relative icons and launch scope. Keep the
// implicit identity (resolved start_url), including any deployment prefix.
export function prepareInstall(file, text) {
  if (file === web + 'manifest.webmanifest') {
    const manifest = JSON.parse(text);
    return JSON.stringify({
      ...manifest,
      name: 'QomposerChat',
      short_name: 'QomposerChat',
      start_url: './',
      scope: './',
      display: 'standalone',
      theme_color: theme,
      background_color: theme,
    }, null, 2) + '\n';
  }
  if (file === web + 'index.html') {
    const anchor = '<meta name="mobile-web-app-capable" content="yes" />';
    if (text.split(anchor).length !== 2) throw Error('Unexpected web app metadata');
    return text.replace(anchor, anchor + `\n    <meta name="theme-color" content="${theme}" />`);
  }
  return text;
}
