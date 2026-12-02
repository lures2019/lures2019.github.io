"""Build a workgroup briefing from an exported period summary. Optional local Ollama prioritisation."""
import argparse
import json
from datetime import date, datetime
from pathlib import Path
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

LABELS = ("烟支", "低位设备", "头侧设备", "佩戴耳机", "哈欠")
ACTIONS = {
    "review": "安全员核对未决事件及司机说明，记录作业状态和适用规程。",
    "materials": "运输班组补齐已确认事件的调度、排班或车辆记录，再判定相关路径。",
    "verify": "安全管理人员对照已核实路径指定责任岗位、到期日和复验材料。",
    "coverage": "设备员核对当班通电、取流和断流日志，登记未覆盖时段。",
}


FACTORS = {
    "O1":"安全责任与整改","O2":"岗位规程与标准","O3":"排班、生产与休息","O4":"外委与属地交接","O5":"车辆维护与投入",
    "S1":"当班巡查与纠正","S2":"培训与实操考核","S3":"危险排查与整改","S4":"计划、指令与调度",
    "P1":"休息与当班适岗状态","P2":"司机对风险的理解","P3":"车型操作与应急技能","P4":"是否同时处理其他任务",
    "P5":"是否反复省略步骤或冒险","P6":"路面、视距与照明","P7":"车辆状态、视野与告警",
    "A1":"驾驶操纵","A2":"矿区交通规则","A3":"安全确认与防护","A4":"驾驶中注意转移","A5":"疲劳迹象",
}


def path_rows(rows, confirmed):
    result = []
    for row in rows:
        nodes = row["nodes"]
        if not isinstance(nodes, list) or not 2 <= len(nodes) <= len(FACTORS) or any(node not in FACTORS for node in nodes):
            raise ValueError("报告路径含未知因素，请核对原始汇总版本。")
        events = count(row["events"])
        rank = count(row["rank"])
        if not 0 < events <= confirmed or not rank:
            raise ValueError("路径支持事件数或名次无效。")
        result.append(f"| {rank} | " + " → ".join(FACTORS[node] for node in nodes) + f" | {events} |")
    return result


def count(value):
    if type(value) is not int or value < 0:
        raise ValueError("汇总计数无效，请使用工作台导出的事件周期报告。")
    return value


def extract(source):
    window = source["window"]
    dates = [date.fromisoformat(window[key]).isoformat() for key in ("from", "to")]
    if dates[1] < dates[0]:
        raise ValueError("周期结束日期早于开始日期。")
    totals = {key: count(source["events"][key]) for key in ("total", "confirmed", "excluded", "pending")}
    if sum(totals[key] for key in ("confirmed", "excluded", "pending")) != totals["total"]:
        raise ValueError("事件总数与各状态合计不一致。")
    classes = {}
    for row in source["classes"]:
        key = row["classId"]
        if type(key) is not int or not 0 <= key < len(LABELS) or key in classes:
            raise ValueError("类别缺失或重复。")
        classes[key] = count(row["confirmed"])
        if classes[key] > totals["confirmed"]:
            raise ValueError("类别确认数超过确认事件总数。")
    if len(classes) != len(LABELS):
        raise ValueError("报告须含五类计数。")
    mixed = count(source["events"].get("mixedPending", 0))
    if mixed > totals["confirmed"]:
        raise ValueError("部分确认数大于确认总数。")
    options = ["coverage"]
    if totals["pending"] or mixed:
        options.append("review")
    if totals["confirmed"]:
        options.append("materials")
    if source.get("paths"):
        options.append("verify")
    # Only validated numbers and fixed identifiers leave this function. Never forward free text.
    return dates, totals, [classes[i] for i in range(5)], options


def prioritise(model, totals, classes, options):
    payload = {"model": model, "stream": False, "options": {"temperature": 0},
               "format": {"type": "object", "properties": {"order": {"type": "array",
                          "items": {"enum": options}}}, "required": ["order"]},
               "messages": [{"role": "system", "content": "请按班组交班的合理顺序排列所有措施代号，每个恰好一次。"},
                            {"role": "user", "content": json.dumps({"totals": totals,
                             "confirmedPerClass": classes, "actions": {k: ACTIONS[k] for k in options}},
                             ensure_ascii=False)}]}
    req = Request("http://127.0.0.1:11434/api/chat", data=json.dumps(payload).encode(),
                  headers={"Content-Type": "application/json"})
    class LocalOnly(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            raise ValueError("本地模型服务发生重定向。")
    with build_opener(ProxyHandler({}), LocalOnly()).open(req, timeout=90) as response:
        answer = json.loads(response.read(131072))
    result = json.loads(answer["message"]["content"])["order"]
    if not isinstance(result, list) or sorted(result) != sorted(options):
        raise ValueError("本地模型返回的排序无效。")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summary", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--ollama", metavar="INSTALLED_MODEL")
    args = parser.parse_args()
    if args.summary.stat().st_size > 4 * 1024 * 1024 or args.summary.resolve() == args.out.resolve():
        parser.error("请选择工作台导出的汇总文件，并另选输出文件。")
    source = json.loads(args.summary.read_text(encoding="utf-8-sig"))
    dates, totals, classes, options = extract(source)
    cutoff = datetime.fromisoformat(source["asOf"].replace("Z", "+00:00"))
    if cutoff.utcoffset() is None:
        parser.error("统计截止时刻须含时区。")
    method = "按工作规则排列"
    if args.ollama:
        try:
            options = prioritise(args.ollama, totals, classes, options)
            method = "经本地模型辅助排序"
        except (OSError, ValueError, KeyError, TypeError) as exc:
            method = "本地模型未返回有效顺序，采用工作规则"
            print(method, type(exc).__name__)
    lines = ["# 运输安全交班草稿" + ("（合成示例）" if source.get("syntheticExample") is True else ""), "", f"统计期间为 {dates[0]} 至 {dates[1]}（北京时间）。",
             f"汇总采用 {cutoff.isoformat()} 时可见的记录与结论。",
             f"共有 {totals['total']} 起已登记事件，其中已确认 {totals['confirmed']} 起，"
             f"已排除 {totals['excluded']} 起，待核实 {totals['pending']} 起。", "",
             "| 已确认类别 | 涉及事件数 |", "| --- | ---: |"]
    lines += [f"| {label} | {n} |" for label, n in zip(LABELS, classes)]
    lines += ["", "同一事件可涉及多类。设备覆盖情况需另行核对。", "", "## 有现场材料支持的路径", ""]
    ranked = path_rows(source["paths"], totals["confirmed"])
    if ranked:
        lines += ["| 名次 | 核实路径 | 独立事件数 |", "| ---: | --- | ---: |", *ranked]
    else:
        lines.append("本期尚无人工核实且仍有效的路径。")
    lines += ["", f"## 建议跟进事项（{method}）", ""]
    lines += [f"{i}. {ACTIONS[key]}" for i, key in enumerate(options, 1)]
    lines += ["", "安全员核定后填入责任岗位、期限与复验方式，再通过工作台登记。", ""]
    args.out.write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    main()
