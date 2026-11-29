// Real require("<entry>") calls from a parsed AST. Comments, strings and
// regex literals cannot masquerade as calls after parsing — shared by the
// integrity gate and the patcher's idempotence check so they agree.
export function requireOffsets(ast, target) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression'
      && node.callee?.type === 'Identifier'
      && node.callee.name === 'require'
      && node.arguments[0]?.type === 'Literal'
      && node.arguments[0].value === target
    ) found.push(node.start);
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object' && typeof value.type === 'string') walk(value);
    }
  };
  walk(ast);
  return found;
}

export function hasLiveLoader(source, ast, entry, beginMarker = '// freebuff-ads-remover:begin', endMarker = '// freebuff-ads-remover:end') {
  const begin = source.indexOf(beginMarker);
  const end = source.indexOf(endMarker, begin + 1);
  return begin >= 0 && end > begin
    && requireOffsets(ast, entry).some((offset) => offset > begin && offset < end);
}
