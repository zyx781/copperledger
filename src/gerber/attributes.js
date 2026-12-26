// Gerber 2026.05 §§5.4–5.6。KiCad 也会用 G04 #@! 保存相同的属性。
// 改变脚号不清除网络，TD 按名称清除对象属性，不影响文件属性。
export function gerberAttributes() {
  const file = {}, issues = [];
  const fields = new Set(['FileFunction','FilePolarity','GenerationSoftware','SameCoordinates','ProjectId']);
  let pad, net;
  const decode = s => s.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8}))/g, (raw,a,b) => {
    const n = Number.parseInt(a ?? b,16);
    return n <= 0x10ffff ? String.fromCodePoint(n) : raw;
  });
  function read(cmd) {
    const [name, ...args] = cmd.split(',');
    const key = name.slice(3);
    if (name.startsWith('TF.') && fields.has(key)) {
      if (Object.hasOwn(file,key)) issues.push('重复的文件属性 ' + name);
      else file[key] = args.map(decode);
    } else if (name === 'TO.P') {
      pad = null;
      if (args.length < 2 || args.length > 3 || !args[0]) issues.push('不完整的焊盘属性 TO.P');
      else pad = { ref:decode(args[0]), pin:decode(args[1]) };
    } else if (name === 'TO.N') {
      // 不以多网、空网名或约定占位符代表真实网名。
      net = args.length === 1 && args[0] && args[0] !== 'N/C' ? decode(args[0]) : null;
    } else if (name === 'TD' || name === 'TD.N' || name === 'TD.P') {
      if (name !== 'TD.P') net = null;
      if (name !== 'TD.N') pad = null;
    }
  }
  return { file, issues, read, pad: () => pad ? { ...pad, net:net ?? null } : null };
}
