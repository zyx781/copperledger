export const REAL = ['real-short','real-clearance','hole-spacing','board-edge'];
export const WAIVABLE = ['same-net-contact','engine-noise'];
export const PENDING = ['unexplained','spacing-review'];
export const CLASSES = [...REAL,...WAIVABLE,...PENDING];
export const NON_GEOMETRIC = ['connectivity', 'netlist-mismatch', 'constraint-review'];
const total = (keys,counts) => keys.reduce((n,k)=>n+(counts?.[k]??0),0);
export const realCount = counts => total(REAL,counts);
export const pendingCount = counts => total(PENDING,counts);

export const CLASS_LABELS = {
  'real-short': '真实短路',
  'real-clearance': '间距不足',
  'hole-spacing': '孔间距不足',
  'board-edge': '板边间距不足',
  'same-net-contact': '同网接触（可豁免）',
  'engine-noise': '引擎噪声（可豁免）',
  unexplained: '未裁定',
  'spacing-review': '间距已复算，待复核',
  connectivity: '连通性（非几何）',
  'netlist-mismatch': '网表不一致（非几何）',
  'constraint-review': '差分对或长度待核对',
};

/** 严重度排序权重（与报告页一致） */
export const CLASS_WEIGHT = {
  'real-short': 0,
  'real-clearance': 1,
  'hole-spacing': 2,
  'board-edge': 2,
  unexplained: 3,
  'spacing-review': 3,
  'same-net-contact': 4,
  'engine-noise': 5,
  connectivity: 6,
  'netlist-mismatch': 7,
  'constraint-review': 8,
};
