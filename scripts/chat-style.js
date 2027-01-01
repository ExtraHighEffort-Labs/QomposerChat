// Translate .Module__class selectors to the CSS modules in the pinned web
// clients. Read the static exports as data, without executing their bundles.
export function chatStyle(css, clients) {
  const tables = new Map();
  for (const client of clients) {
    for (const [,name,body] of client.matchAll(/var (\w+)_module_css_default=\{([^{}]*)\}/g)) {
      if (!css.includes('.' + name + '__')) continue;
      if (tables.has(name)) throw Error('Ambiguous CSS module ' + name);
      const classes = new Map();
      for (const [,key,value] of body.matchAll(/"([\w-]+)":`([a-zA-Z_][\w-]*)`/g))
        classes.set(key,value);
      tables.set(name,classes);
    }
  }
  return css.replace(/\.([A-Za-z0-9]+)__([\w-]+)/g, (selector,name,key) => {
    const value = tables.get(name)?.get(key);
    if (!value) throw Error('Unknown web selector ' + selector);
    return '.' + value;
  });
}
