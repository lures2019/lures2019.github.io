export const names=["烟支","低位设备","头侧设备","佩戴耳机","哈欠"];
export const branches={
  A1:{name:"驾驶操纵",coverage:"人工 / 车辆数据",need:"取证需操作顺序、驻车状态、车辆工况和当班作业规程。",checks:["请调度与设备员对齐工况时间和作业指令。","对照规程核验倒车、排土或驻车步骤，再决定培训或设备检查。"]},
  A2:{name:"交通运行",coverage:"轨迹 / 调度记录",need:"超速、跟车或未让行需速度、定位、路段限值与会车记录。",checks:["核实同一时钟下的车速、位置及该路段规则。","由运输队复核路口组织、限速设置和调度安排。"]},
  A3:{name:"确认与防护",coverage:"人工核查",need:"安全带、环境确认和驻车防护需补充视角、操作日志或现场观察。",checks:["由班组核验作业前检查和本次操作记录。","如有缺口，明确规程、岗位实操及下次检查日期。"]},
  A4:{name:"分心行为",coverage:"四类视觉线索",need:"烟支、低位设备、头侧设备或耳机只说明画面出现目标。先确认车辆是否作业、物品用途及适用规则。",checks:["头侧对讲机先核实是否为岗位允许的调度通信，停车或合规通信可登记合规。","区分已佩戴和未佩戴耳机、手持查看与通话，允许司机补充情境。","由班组复核现场纠偏与通信约定；涉及外委时再查准入、培训和双方规则一致性。"]},
  A5:{name:"疲劳表征",coverage:"哈欠视觉线索",need:"一次张口不足以认定疲劳驾驶。补充前后片段、当班连续作业时长和休息安排。",checks:["先核对是否说话、遮挡或画质导致的误识。","由调度核查班次、休息和连续作业记录，必要时按企业制度安排替班或休息。","复验检查排班措施及执行情况；不得据图诊断健康状况。"]}
};
export const publicProfile={schema:"demo",name:"公开教学图谱",nodes:{context:"现场情境",review:"岗位复核",schedule:"班次与休息",A4:"可疑分心表征",A5:"待核疲劳表征"},chains:[{path:["context","review","A4"],theme:"调度通信核查示例"},{path:["schedule","review","A5"],theme:"疲劳表征核查示例"}]};
export function parseProfile(data){
 if(data?.schema!=="drivecue-paths-1" || !/^[a-f0-9]{64}$/.test(data.documentSha256) || !Array.isArray(data.chains) || data.chains.length!==6 || !data.nodes || Object.keys(data.nodes).length!==21) throw Error("请使用由最终返修稿生成的 mine-profile.json（21项因素、6条候选路径）。");
 for(const [k,v] of Object.entries(data.nodes)) if(!/^(?:O[1-5]|S[1-4]|P[1-7]|A[1-5])$/.test(k)|| typeof v!=="string" || !v.trim()||v.length>90)throw Error("因素字典无效");
 const ids=new Set();
 for(const c of data.chains){
   if(!Array.isArray(c.path)||c.path.length<3||c.path.length>5||new Set(c.path).size!==c.path.length||c.path.some(n=>!Object.hasOwn(data.nodes,n))||!Object.hasOwn(branches,c.path.at(-1))||!Number.isFinite(c.strength)||c.strength<=0||typeof c.theme!=="string"||c.theme.length>100)throw Error("候选路径的节点或强度无效");
   ids.add(c.path.join("/"));
 }
 if(ids.size!==6)throw Error("存在重复路径");
 return data;
}
