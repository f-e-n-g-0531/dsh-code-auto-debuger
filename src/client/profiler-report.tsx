import React from "react";

const stackHeading = "完整已记录调用栈";
const eventHeading =
  /^事件 [0-9]+ · ETL .+ ms · 线程 [0-9]+ · 叶帧 → 调用者(?: · (?:缺栈|原始栈截断))*$/;
const lf = String.fromCharCode(10);
export function ProfilerReport({ text }: { text: string }) {
  const lines = text
    .split(lf)
    .map((line) =>
      line.endsWith(String.fromCharCode(13)) ? line.slice(0, -1) : line,
    );
  const split = lines.lastIndexOf(stackHeading);
  const events: string[][] = [];
  if (split >= 0)
    for (const line of lines.slice(split + 1)) {
      if (!line) continue;
      if (eventHeading.test(line)) events.push([line]);
      else if (!events.length) break;
      else events.at(-1)!.push(line);
    }
  const canFold =
    events.length > 0 &&
    events.every(
      ([header, ...frames]) => frames.length || header.includes("缺栈"),
    );
  const body = canFold ? lines.slice(0, split).join(lf).trimEnd() : text;
  return (
    <div className="ad-profiler-report-text">
      <div className="ad-profiler-report-body">{body}</div>
      {canFold && (
        <details className="ad-profiler-report-evidence">
          <summary>完整调用栈 · {events.length} 条事件</summary>
          <p className="ad-hint">
            按叶帧到调用者排列。展开事件查看全部已记录帧。
          </p>
          {events.map(([header, ...frames], index) => (
            <details
              key={`${index}:${header}`}
              className="ad-profiler-report-event"
            >
              <summary>
                {header.replace(" · 叶帧 → 调用者", "")}{" "}
                <span className="ad-hint">· {frames.length} 帧</span>
              </summary>
              {frames.length > 0 && <pre>{frames.join(lf)}</pre>}
            </details>
          ))}
        </details>
      )}
    </div>
  );
}
