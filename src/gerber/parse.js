/**
 * RS-274X（Gerber）子集解析器：只读铜层，目的是给 `reconcile` 提供**制造输出**这一侧的几何。
 *
 * ## 支持范围（明确写出来，不支持的必须报出来而不是静默忽略）
 *
 * 命令：
 *  - `%FSLAX<int><dec>Y<int><dec>*%` 格式声明（**只支持绝对坐标 LA**）
 *  - `%MOMM*%` / `%MOIN*%` 单位（统一换算到 mm）
 *  - `%ADD<n><形状>,<参数>*%` 光圈：`C` 圆、`R` 矩形、`O` 长圆、`P` 正多边形
 *  - `G01` 直线、`G02/G03` 圆弧（离散成折线）、`G36/G37` 区域填充、
 *    `G70/G71` 单位、`G75` 多象限、`D01/D02/D03`、`Dnn` 选光圈、`M02`
 *  - TF、TO.P、TO.N、TD 属性含 KiCad 的 G04 #@! 写法。只记录闪绘焊盘标注。
 *  - `%LPD*%` / `%LPC*%` 仅支持嘉立创内电层 PlaneZone 和外层文字经过包含性检查的局部擦除。其他 LPC 降级。
 *  - `%AM…%` 光圈宏：识别 KiCad 和嘉立创各四类模板的闪绘，其余宏明确列出。
 *
 * ## 为什么只做子集
 *
 * 本项目不是要做通用 Gerber 工具，是要回答一个问题：
 * "制造输出里的铜，和版图里的铜、和网表声明的意图，是不是同一块铜"。
 * 对这个用途来说，面积、包围盒、图元数量、连通性就够；
 * 未解析的光圈宏会在报告中单列。
 */

import { gerberAttributes } from './attributes.js';
import { planeExposure } from './plane.js';
import { readMacro, macroAperture, isMacroFlash } from './macros.js';

// 以闪绘中心和路径坐标为准，与解析时的检查使用同一口径。
export function gerberBounds({flashes,draws,regions}) {
  let bbox = null;
  const extend = (x, y) => {
    if (!bbox) bbox = { minX: x, minY: y, maxX: x, maxY: y };
    else {
      if (x < bbox.minX) bbox.minX = x;
      if (x > bbox.maxX) bbox.maxX = x;
      if (y < bbox.minY) bbox.minY = y;
      if (y > bbox.maxY) bbox.maxY = y;
    }
  };
  for (const f of flashes) extend(f.x, f.y);
  for (const d of draws) { extend(d.a.x, d.a.y); extend(d.b.x, d.b.y); }
  for (const r of regions) for (const p of r.pts) extend(p.x, p.y);
  return bbox;
}

/**
 * @typedef {{shape:string, params:number[], diameter?:number, name?:string, points?:Pt[], radius?:number, viaPad?:boolean, smdPad?:boolean, washerPad?:boolean} } Aperture
 * @typedef {{x:number,y:number}} Pt
 * @typedef {{kind:'flash', x:number,y:number, ap:number, circleFill?:boolean, viaGroup?:boolean, padGroup?:boolean, pad?:{ref:string,pin:string,net:string|null}, netName?:string, component?:string}} Flash
 * @typedef {{kind:'draw', a:Pt, b:Pt, ap:number, profileArc?:boolean, trackLine?:boolean, component?:string, netName?:string}} Draw
 * @typedef {{kind:'region', pts:Pt[], component?:string, netName?:string, teardrop?:boolean, padRegion?:boolean, arcApprox?:boolean, planeZone?:boolean, holes?:Pt[][]}} Region
 * @typedef {Flash|Draw|Region} GerberPrim
 */

/**
 * 解析一份 Gerber 文本。
 *
 * @param {string} text
 * @returns {{
 *   unit:'mm', format:{intDigits:number, decDigits:number, absolute:boolean},
 *   apertures:Map<number,Aperture>,
 *   flashes:Flash[], draws:Draw[], regions:Region[],
 *   bbox:null|{minX:number,minY:number,maxX:number,maxY:number},
 *   stats:Record<string,number>, unsupported:string[], comments:string[], fileAttributes:Record<string,string[]>,
 *   attributeIssues:string[], standardFrame:boolean, easyEdaFrame?:boolean, profileStarts?:number[], hasTrackGroup?:boolean, trackError?:boolean, unconfirmedErasures?:boolean
 * }}
 */
export function parseGerber(text) {
  const attributes = gerberAttributes();
  const stats = {
    flashes: 0, draws: 0, arcDraws: 0, regions: 0, regionContours: 0,
    apertureDefs: 0, lpcPolarityBlocks: 0, macroApertures: 0, supportedMacroApertures: 0, macroFlashes: 0, unknownCommands: 0, lines: 0,
  };
  /** @type {string[]} */
  const unsupported = [];
  /** @type {string[]} */
  const comments = [];
  /** @type {Map<number,Aperture>} */
  const apertures = new Map();
  /** @type {Flash[]} */
  const flashes = [];
  /** @type {Draw[]} */
  const draws = [];
  /** @type {Region[]} */
  const regions = [];

  let intDigits = 4;
  let decDigits = 5;
  let absolute = true;
  let scale = 1; // → mm
  let unitSeen = false;
  let formatSeen = false, standardFrame = true;

  let curX = 0;
  let curY = 0;
  let curAp = 0;
  let interpolate = 1; // 1 = linear, 2/3 = arc
  let singleQuadrant = false;
  let regionMode = false;
  const plane=planeExposure();
  const plot={regions,draws,flashes,apertures};
  let textSafe=true;
  // F214 只有嘉立创导出头和完整的同名分组可以提供泪滴来源，注释不改变实际几何。
  let jlc = false, dropStart = -1, dropError = false;
  let padStart = -1, padError = false, arcApprox = false;
  let circleStart = -1, circleError = false;
  const graphics=[];
  let graphic=null,graphicError=false;
  let profileStarts = null;
  let inTracks=false, trackSeen=false, trackError=false;
  let viaGroup = null, viaError = false, viaSeen = false;
  let regionComponent = null, regionNet = null;
  /** @type {Pt[]} */
  let contour = [];
  const macros = new Map();

  const num = (s) => {
    const v = Number(s);
    return Number.isFinite(v) ? v : 0;
  };
  /** 坐标串 → mm。省略前导零，所以整数部分位数固定为 intDigits。 */
  const coord = (s) => {
    const neg = s.startsWith('-');
    const body = neg ? s.slice(1) : s;
    const v = Number(body) / 10 ** decDigits;
    return (neg ? -v : v) * scale;
  };

  // 弧点表排除起点、包含终点，区域已有起点，独立绘线须从当前坐标起画。
  const interpolateArc = (x,y,cmd) => {
    const a={x:curX,y:curY}, b={x,y};
    const pts=singleQuadrant ? null : arcPoints(a,b,interpolate===3,cmd,coord,scale*10**(-decDigits), !!profileStarts || (regionMode && (padStart>=0 || plane.active)));
    if (!pts) {
      unsupported.push(`${singleQuadrant ? 'G74 单象限' : '圆心或半径无效'}的圆弧没进 IR，不是没有，暂以弦表示: ${cmd}`);
      return [b];
    }
    return pts;
  };

  // 把 %...% 块单独拎出来，剩下的按 * 分句
  const blocks = text.split(/(%[^%]*%)/g).filter((s) => s.length > 0);
  for (const block of blocks) {
    if (block.startsWith('%')) {
      const body = block.slice(1, -1).trim();
      if (body.startsWith('AM')) {
        const name = body.split('*',1)[0].slice(2).trim();
        const m = macros.has(name) ? null : readMacro(body);
        macros.set(name,m);
        if (!m) unsupported.push(`光圈宏定义 ${name} 重复或不支持。没进 IR，不是没有。`);
        continue;
      }
      for (const cmd of body.split('*').filter((s) => s.trim())) {
        const c = cmd.trim();
        if (/^(?:LM|LR|LS|OF|MI|SF|IR|AS|SR|IPNEG)/.test(c)) standardFrame = false;
        if (c.startsWith('FS')) {
          if (formatSeen || !/^FSLAX(\d)(\d)Y\1\2$/.test(c)) standardFrame = false;
          formatSeen = true;
          // FSLAX45Y45 → L=leading zeros omitted, A=absolute
          const m = /^FS([LT]?)([AI]?)X(\d)(\d)Y(\d)(\d)/.exec(c);
          if (m) {
            intDigits = Number(m[3]);
            decDigits = Number(m[4]);
            absolute = m[2] !== 'I';
            if (!absolute) unsupported.push('FS: 增量坐标（I）不支持');
            if (m[1] === 'T') unsupported.push('FS: 保留后导零（T）不支持');
          } else unsupported.push(`FS 无法解析: ${c}`);
        } else if (c.startsWith('MO')) {
          if (unitSeen || !['MOMM','MOIN'].includes(c)) standardFrame = false;
          unitSeen = true;
          if (c.startsWith('MOMM')) scale = 1;
          else if (c.startsWith('MOIN')) scale = 25.4;
          else unsupported.push(`MO 无法解析: ${c}`);
        } else if (c.startsWith('ADD')) {
          const m = /^ADD(\d+)([A-Za-z_.$][\w.$]*)(?:,(.*))?$/.exec(c);
          if (!m) { unsupported.push(`AD 无法解析: ${c}`); continue; }
          const code = Number(m[1]);
          const shape = m[2];
          const params = (m[3] ?? '').split('X').filter((s) => s !== '').map(Number);
          if (/^[CRPO]$/.test(shape)) {
            // 正多边形的边数和旋转角没有长度单位。
            const scaled = params.map((v,i) => !Number.isFinite(v) ? 0 : shape==='P' && (i===1 || i===2) ? v : v * scale);
            const ap = { shape, params: scaled };
            if (shape === 'C') ap.diameter = scaled[0] ?? 0;
            if (shape==='C' && attributes.apertureFunction()==='ViaPad' && scaled.length===1) ap.viaPad=true;
            if (attributes.apertureFunction()==='SMDPad') ap.smdPad=true;
            if (attributes.apertureFunction()==='WasherPad') ap.washerPad=true;
            apertures.set(code, ap);
            stats.apertureDefs++;
          } else {
            const ap = macroAperture(macros.get(shape),m[3],scale);
            stats.macroApertures++;
            if (ap) {
              apertures.set(code,ap);
              stats.supportedMacroApertures++;
            } else {
              apertures.set(code, { shape: 'MACRO', params: [], name: shape });
              unsupported.push(`光圈宏 ${shape}（D${code}）或参数不支持。没进 IR，不是没有。`);
            }
          }
        } else if (c.startsWith('AM')) {
          unsupported.push('光圈宏未独立成块。没进 IR，不是没有。');
        } else if (c === 'LPD' || c === 'LPC') {
          plane.polarity(c==='LPC',regionMode,graphic,plot);
          if(c==='LPC')stats.lpcPolarityBlocks++;
        } else if (c.startsWith('TF') || c.startsWith('TA') || c.startsWith('TO') || c.startsWith('TD')) {
          attributes.read(c);
        } else if (c.startsWith('SR')) {
          unsupported.push(`SR（步进重复）不支持: ${c}`);
        } else if (c.startsWith('IP')) {
          if (!c.startsWith('IPPOS')) unsupported.push(`IP（镜像/负像）不支持: ${c}`);
        } else if (c.startsWith('LN') || c.startsWith('LP')) {
          // 层名 / 极性（LP 已在上面处理）
        } else if (c.length) {
          stats.unknownCommands++;
          unsupported.push(`扩展命令未识别: ${c}`);
        }
      }
      continue;
    }

    // 普通命令：按 * 分句
    for (const rawCmd of block.split('*')) {
      const cmd = rawCmd.trim();
      if (!cmd) continue;
      stats.lines++;

      // 纯 G 代码
      if (cmd.startsWith('G04')) {
        const comment = cmd.slice(3).trim();
        comments.push(comment);
        if (comment==='Layer: BoardOutlineLayer' && !draws.length) profileStarts=[];
        if (/^EasyEDA Pro v\d+\.\d+\.\d+(?:,|$)/.test(comment)) jlc = true;
        if (jlc && / (Start|End)$/.test(comment)) {
          plane.comment(comment,!regions.length && !draws.length && !flashes.length,regionMode);
          // 只保存完整的原生图形区段。不得把任意注释后的铜归为图形。
          const art=/^(Text|Image) (Start|End)$/.exec(comment);
          if(art?.[2]==='Start' && !graphic && !regionMode && !plane.active && !plane.clear){
            graphic={group:art[1],draw:draws.length,region:regions.length,flash:flashes.length};
          }else if(art?.[2]==='End' && graphic?.group===art[1] && !regionMode && !plane.clear &&
            graphic.flash===flashes.length && (graphic.draw<draws.length || graphic.region<regions.length)){
            graphics.push({...graphic,drawEnd:draws.length,regionEnd:regions.length});
            graphic=null;
          }else if(art || graphic)graphicError=true;
          if(comment==='Track Start' && !trackSeen && !regionMode)inTracks=trackSeen=true;
          else if(comment==='Track End' && inTracks && !regionMode)inTracks=false;
          else if(inTracks || comment.startsWith('Track '))trackError=true;
          if (comment === 'Via Start' && !viaSeen && !regionMode) {
            viaSeen = true;
            viaGroup = {start:flashes.length, draws:draws.length, regions:regions.length};
          } else if (comment === 'Via End' && viaGroup && !regionMode &&
                     viaGroup.draws===draws.length && viaGroup.regions===regions.length) {
            for(let i=viaGroup.start;i<flashes.length;i++)flashes[i].viaGroup=true;
            viaGroup=null;
          } else if (viaGroup || comment.startsWith('Via ')) viaError=true;
          if (comment === 'Circle Start' && circleStart < 0 && !regionMode) circleStart = flashes.length;
          else if (comment === 'Circle End' && circleStart >= 0 && !regionMode) {
            // Circle 还可包含空心圆的 G02/G03 描边，只标注这个组中的 D03。
            for (let i = circleStart; i < flashes.length; i++) flashes[i].circleFill = true;
            circleStart = -1;
          } else if (circleStart >= 0 || comment.startsWith('Circle ')) circleError = true;
          if (comment === 'Pad Start' && padStart < 0 && !regionMode) padStart = regions.length;
          else if (comment === 'Pad End' && padStart >= 0 && !regionMode) {
            for (let i=padStart; i<regions.length; i++) regions[i].padRegion = true;
            padStart = -1;
          } else if (padStart >= 0 || comment.startsWith('Pad ')) padError = true;
          if (comment === 'TearDrop Start' && dropStart < 0 && !regionMode) dropStart = regions.length;
          else if (comment === 'TearDrop End' && dropStart >= 0 && !regionMode) {
            for (let i=dropStart; i<regions.length; i++) regions[i].teardrop = true;
            dropStart = -1;
          } else if (dropStart >= 0 || comment.startsWith('TearDrop ')) dropError = true;
        }
        if (comment.startsWith('#@! ')) attributes.read(comment.slice(4).trim());
        continue;
      }

      // 可能带多个 G，再带坐标，例如 G01X100Y200D01
      const gs = [...cmd.matchAll(/G(\d+)/g)].map((m) => Number(m[1]));
      for (const g of gs) {
        if ([70,71,91].includes(g)) standardFrame = false;
        if (g === 1) interpolate = 1;
        else if (g === 2) interpolate = 2;
        else if (g === 3) interpolate = 3;
        else if (g === 36) {
          if (plane.active && regionMode) plane.fail();
          if (regionMode) textSafe=false;
          if (padStart>=0 && regionMode) padError=true;
          arcApprox = false;
          regionMode = true;
          contour = [];
          regionComponent = attributes.graphic();
          regionNet = attributes.net();
        }
        else if (g === 37) {
          if (!regionMode || contour.length<4 || contour[0].x!==contour.at(-1).x ||
              contour[0].y!==contour.at(-1).y || (graphic && arcApprox)) textSafe=false;
          if (padStart>=0 && (!regionMode || contour.length<4 || contour[0].x!==contour.at(-1).x ||
              contour[0].y!==contour.at(-1).y)) padError=true;
          if (plane.active && (!regionMode || contour.length<4 ||
              Math.hypot(contour[0].x-contour.at(-1).x,contour[0].y-contour.at(-1).y)>0.000015)) plane.fail();
          // 只用单一、闭合的直线轮廓定位封装图形，不给近似形状附加身份。
          let component = null, netName = null;
          // 区域轮廓常常把起点重复写在末尾，去掉这个重复点（与板框环的处理一致）
          if (contour.length >= 4) {
            const a = contour[0];
            const b = contour[contour.length - 1];
            if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-6) {
              if (a.x===b.x && a.y===b.y && attributes.graphic()===regionComponent && attributes.net()===regionNet) {
                component=regionComponent;
                netName=regionNet;
              }
              contour = contour.slice(0, -1);
            }
          }
          if (contour.length >= 3) {
            if(plane.active || plane.clear) plane.region(contour,regions);
            else regions.push({ kind: 'region', pts: contour, ...(padStart>=0 && arcApprox ? {arcApprox:true} : {}), ...(component ? {component} : {}), ...(netName ? {netName} : {}) });
            stats.regions++;
            stats.regionContours++;
          }
          regionMode = false;
          contour = [];
        } else if (g === 70) { scale = 25.4; unitSeen = true; }
        else if (g === 71) { scale = 1; unitSeen = true; }
        else if (g === 74 || g === 75 || g === 54 || g === 55 || g === 90 || g === 91) {
          if (g === 74 || g === 75) singleQuadrant=g===74;
          if (g === 91) unsupported.push('G91（增量模式）不支持');
        } else {
          stats.unknownCommands++;
          unsupported.push(`G 代码未识别: G${g}`);
        }
      }

      // 光圈选择
      const apSel = /(?:^|G54)D(\d{2,})\*?$/.exec(cmd);
      if (apSel) { curAp = Number(apSel[1]); continue; }
      const bareD = /^D(\d{2,})$/.exec(cmd);
      if (bareD) { curAp = Number(bareD[1]); continue; }

      const xm = /X([+-]?\d+)/.exec(cmd);
      const ym = /Y([+-]?\d+)/.exec(cmd);
      const dm = /D(0?[123])\*?$/.exec(cmd);
      if (!xm && !ym && !dm) continue;

      const nx = xm ? coord(xm[1]) : curX;
      const ny = ym ? coord(ym[1]) : curY;
      const op = dm ? Number(dm[1]) : 0;
      if(inTracks && (regionMode || op===3))trackError=true;
      if (profileStarts && op===2 && !regionMode) profileStarts.push(draws.length);

      if (plane.active && (!regionMode || !(op===2 && !contour.length || op===1 && contour.length))) plane.fail();
      if (regionMode) {
        if (!((op===2 && !contour.length) || (op===1 && contour.length))) textSafe=false;
        if (padStart>=0 && ((op===2 && contour.length) || op===3 || (op===1 && !contour.length))) padError=true;
        if (op===1 && interpolate!==1) arcApprox=true;
        if ((op===2 && contour.length) || (op===1 && interpolate!==1) ||
            attributes.graphic()!==regionComponent || attributes.net()!==regionNet) regionComponent=regionNet=null;
        if (op === 2) { contour = [{ x: nx, y: ny }]; }
        else if (op === 1) {
          if (interpolate === 1) contour.push({ x: nx, y: ny });
          else {
            contour.push(...interpolateArc(nx,ny,cmd));
          }
        }
      } else if (plane.clear) {
        plane.fail();
      } else if (op === 3) {
        const pad = attributes.pad();
        // 内层的通孔闪绘可能只有 .C 和 .N。不能凭位号补猜脚号，也不能丢失网络。
        const component=attributes.graphic(), netName=attributes.net();
        flashes.push({ kind: 'flash', ...(padStart>=0 ? {padGroup:true} : {}), x: nx, y: ny, ap: curAp, ...(pad ? {pad} : {}),
          ...(component ? {component} : {}), ...(netName ? {netName} : {}) });
        stats.flashes++;
      } else if (op === 1) {
        if (interpolate === 1) {
          const component=attributes.graphic(), netName=attributes.net();
          draws.push({ kind: 'draw', a: { x: curX, y: curY }, b: { x: nx, y: ny }, ap: curAp, ...(inTracks ? {trackLine:true}:{}),
            ...(component ? {component} : {}), ...(netName ? {netName} : {}) });
          stats.draws++;
        } else {
          const pts = [{x:curX,y:curY}, ...interpolateArc(nx,ny,cmd)];
          for (let i = 0; i + 1 < pts.length; i++) {
            draws.push({ kind: 'draw', a: pts[i], b: pts[i + 1], ap: curAp, ...(profileStarts?{profileArc:true}:{}) });
            stats.draws++;
          }
          stats.arcDraws++;
        }
      }
      curX = nx;
      curY = ny;
    }
  }

  stats.emptyComponents=attributes.emptyComponents();
  const bbox=gerberBounds({flashes,draws,regions});

  if(graphic || graphicError){
    graphics.length=0;
    unsupported.push('嘉立创铜层图形分组不完整，文字或图片的归属没进 IR，不是没有。');
  }
  if (inTracks || trackError) {
    trackError=true;
    for (const d of draws)delete d.trackLine;
    unsupported.push('嘉立创走线分组不完整，直线归属没进 IR，不是没有。');
  }
  if (viaError || viaGroup) {
    for (const f of flashes) delete f.viaGroup;
    unsupported.push('嘉立创过孔分组不完整或含其他几何，过孔归属没进 IR，不是没有。');
  }
  if (circleError || circleStart >= 0) {
    for (const f of flashes) delete f.circleFill;
    unsupported.push('嘉立创圆形分组不完整，闪绘归属没进 IR，不是没有。');
  }
  if (padError || padStart >= 0) {
    for (const r of regions) delete r.padRegion;
    for (const f of flashes) delete f.padGroup;
    unsupported.push('嘉立创焊盘分组或区域轮廓不完整，不能作为焊盘核数。');
  }
  if (dropError || dropStart >= 0) {
    for (const r of regions) delete r.teardrop;
    unsupported.push('嘉立创泪滴分组不完整，独立泪滴归属没进 IR，不是没有。');
  }
  if (!unitSeen) unsupported.push('文件里没有 %MO 单位声明，按 mm 处理');
  for (const f of flashes) {
    const ap=apertures.get(f.ap);
    if (!ap) unsupported.push(`闪绘缺少光圈 D${f.ap}。没进 IR，不是没有。`);
    else if (isMacroFlash(ap)) stats.macroFlashes++;
  }
  for (const d of draws) {
    const ap=apertures.get(d.ap);
    if (!ap || isMacroFlash(ap)) {
      unsupported.push(`走线 D${d.ap} 缺少可扫掠的标准光圈。没进 IR，不是没有。`);
    }
  }

  const easyEdaFrame=jlc && standardFrame && formatSeen && unitSeen && scale===1 &&
    intDigits===4 && decDigits===5 && comments.filter(s=>s.startsWith('Scale:')).join('')===
      'Scale: 100 percent, Rotated: No, Reflected: No';
  const inner=comments.filter(s=>s.startsWith('Layer:')).join('');
  const unconfirmedErasures=plane.finish(easyEdaFrame && /^Layer: InnerLayer(?:[1-9]|[12]\d|30)$/.test(inner),unsupported,stats,
    easyEdaFrame && textSafe && !regionMode && /^Layer: (Top|Bottom)Layer$/.test(inner) &&
    comments.filter(c=>c.startsWith('Gerber Generator version')).join('')==='Gerber Generator version 0.3',plot);
  return {
    unit: 'mm',
    format: { intDigits, decDigits, absolute },
    apertures,
    flashes,
    draws,
    regions,
    bbox,
    stats,
    unsupported: [...new Set(unsupported)],
    comments,
    fileAttributes: attributes.file,
    attributeIssues: attributes.issues,
    standardFrame: standardFrame && formatSeen && unitSeen && !stats.lpcPolarityBlocks,
    ...(jlc ? {easyEdaFrame} : {}),
    ...(jlc && profileStarts ? {profileStarts} : {}),
    ...(graphics.length ? {graphics} : {}),
    ...(trackSeen ? {hasTrackGroup:true} : {}),
    ...(trackError ? {trackError:true} : {}),
    ...(unconfirmedErasures ? {unconfirmedErasures} : {}),
  };
}

/**
 * 圆弧离散。Gerber 用 `G02/G03 X.. Y.. I.. J..` 给圆心相对偏移；
 * 没有 I/J 时按 1/4 圆处理（这类文件少见，遇到会记进 unsupported）。
 *
 * @param {Pt} a 起点
 * @param {Pt} b 终点
 * @param {boolean} ccw
 * @param {string} cmd 原始命令（用于取 I/J）
 * @param {(s:string)=>number} coordFn
 * @param {number} resolution 坐标最小单位（mm）
 * @param {boolean} precisePad 明确的焊盘和平面区域按 0.0001 mm 弓高细分
 */
function arcPoints(a, b, ccw, cmd, coordFn, resolution, precisePad=false) {
  const im = /I([+-]?\d+)/.exec(cmd);
  const jm = /J([+-]?\d+)/.exec(cmd);
  if (!im && !jm) return null;
  const cx = a.x + (im ? coordFn(im[1]) : 0);
  const cy = a.y + (jm ? coordFn(jm[1]) : 0);
  const r = Math.hypot(a.x - cx, a.y - cy);
  const endRadius = Math.hypot(b.x-cx,b.y-cy);
  if (!(r>0) || !(endRadius>0) || !Number.isFinite(r+endRadius) ||
      Math.abs(r-endRadius)>3*resolution+1e-10) return null;
  const a0 = Math.atan2(a.y - cy, a.x - cx);
  let a1 = Math.atan2(b.y - cy, b.x - cx);
  if (ccw) {
    while (a1 <= a0) a1 += Math.PI * 2;
  } else {
    while (a1 >= a0) a1 -= Math.PI * 2;
  }
  const sweep = a1 - a0;
  // 大半径的安装孔分瓣焊盘用固定 5° 弦会超出对账误差。限制弓高，同时限制异常输入的展开量。
  const step=precisePad ? Math.min(Math.PI/36,2*Math.acos(Math.max(-1,1-0.0001/r))) : Math.PI/36;
  const steps=Math.max(4,Math.ceil(Math.abs(sweep)/step));
  if (steps>(precisePad?2048:256)) return null;
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const t = a0 + (sweep * i) / steps;
    out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) });
  }
  out[out.length - 1] = b;
  return out;
}