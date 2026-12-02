import React from "react";

type HeapAmounts = {
  retainedBytes: number;
  temporaryBytes: number;
  removedBytes: number;
  netBytes: number;
};

export type HeapResult = {
  available: boolean;
  warnings: string[];
  rows: (HeapAmounts & { stack: string[] })[];
  totals: HeapAmounts;
  events: number;
  eventsLost: number;
  startMs: number;
  endMs: number;
  partial: boolean;
};

type Traffic = { sentBytes: number; receivedBytes: number };

export type NetworkResult = Traffic & {
  available: boolean;
  warnings: string[];
  buckets: (Traffic & { startMs: number; endMs: number })[];
  peers: (Traffic & { protocol: string; address: string; port: number })[];
};

const amountFormatter = new Intl.NumberFormat("zh-CN", {
  maximumSignificantDigits: 4,
});
const exactFormatter = new Intl.NumberFormat("zh-CN");

function formatBytes(bytes: number | undefined, signed = false, rate = false) {
  if (bytes == null || !Number.isFinite(bytes)) return "不可用";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const magnitude = Math.abs(bytes);
  let size = magnitude;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  const sign = bytes < 0 ? "−" : signed && bytes > 0 ? "+" : "";
  const value =
    unit === 0 && !rate
      ? exactFormatter.format(magnitude)
      : amountFormatter.format(size);
  return `${sign}${value} ${units[unit]}${rate ? "/s" : ""}`;
}

function ByteValue({ value, signed }: { value?: number; signed?: boolean }) {
  const exact =
    value != null && Number.isFinite(value)
      ? `${exactFormatter.format(value)} 字节`
      : undefined;
  return <span title={exact}>{formatBytes(value, signed)}</span>;
}

function Warnings({ warnings }: { warnings?: string[] }) {
  if (!warnings?.length) return null;
  return (
    <ul className="ad-warning" aria-label="数据质量提示">
      {warnings.map((warning, index) => (
        <li key={index}>{warning}</li>
      ))}
    </ul>
  );
}

const heapMetrics = [
  { key: "retainedBytes", label: "新增保留" },
  { key: "temporaryBytes", label: "临时分配后释放" },
  { key: "removedBytes", label: "移除已有分配" },
  { key: "netBytes", label: "净变化" },
] as const;

export function HeapDetails({ result }: { result?: HeapResult }) {
  return (
    <section className="ad-card" aria-label="堆分配">
      <h2>堆分配</h2>
      <Warnings warnings={result?.warnings} />
      {!result ? (
        <p>尚未取得堆分配分析结果。</p>
      ) : !result.available ? (
        <p>
          堆分配数据不可用。此记录没有可用于分析该进程的堆事件，不能据此判断堆分配为零。
        </p>
      ) : (
        <>
          <p>
            ETL 时间：[{result.startMs}, {result.endMs}) ms · 已处理{" "}
            {result.events} 个堆事件
          </p>
          {result.partial && (
            <p className="ad-warning">
              本次堆事件不完整。以下数值只反映已观测到的分配和释放。
            </p>
          )}
          {result.eventsLost > 0 && (
            <p>整份跟踪报告丢失 {result.eventsLost} 个 ETW 事件。</p>
          )}
          <dl className="ad-overview">
            {heapMetrics.map(({ key, label }) => (
              <React.Fragment key={key}>
                <dt>{label}</dt>
                <dd>
                  <ByteValue
                    value={result.totals?.[key]}
                    signed={key === "netBytes"}
                  />
                </dd>
              </React.Fragment>
            ))}
          </dl>
          <p className="ad-hint">
            新增保留：区间内分配，到 B
            时仍保留；临时分配后释放：在区间内分配并释放； 移除已有分配：A
            前分配、区间内释放。净变化 = 新增保留 −
            移除已有分配，不等于进程私有字节变化。
          </p>
          {result.rows?.length ? (
            <div
              className="ad-profiler-table-wrap"
              role="region"
              aria-label="堆分配按调用栈汇总表滚动区"
              tabIndex={0}
            >
              <table
                className="ad-profiler-table"
                aria-label="堆分配按调用栈汇总"
              >
                <caption>
                  主要分配调用栈（共列出 {result.rows.length}{" "}
                  组，上方合计不限于这些组）
                </caption>
                <thead>
                  <tr>
                    <th scope="col">分配调用栈</th>
                    {heapMetrics.map(({ key, label }) => (
                      <th key={key} scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, index) => (
                    <tr key={index}>
                      <td>
                        {row.stack?.length ? (
                          <details className="ad-fold">
                            <summary>
                              {row.stack[row.stack.length - 1]}（
                              {row.stack.length} 帧）
                            </summary>
                            <ol
                              className="ad-stack"
                              aria-label="完整分配调用栈，从根帧到叶帧"
                            >
                              {row.stack.map((frame, frameIndex) => (
                                <li key={frameIndex}>
                                  <code>{frame}</code>
                                </li>
                              ))}
                            </ol>
                          </details>
                        ) : (
                          "未捕获分配调用栈"
                        )}
                      </td>
                      {heapMetrics.map(({ key }) => (
                        <td key={key}>
                          <ByteValue
                            value={row[key]}
                            signed={key === "netBytes"}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>该区间没有可列出的分配调用栈分组。</p>
          )}
        </>
      )}
    </section>
  );
}

const directions = [
  { key: "sentBytes", label: "发送" },
  { key: "receivedBytes", label: "接收" },
] as const;

function rate(bytes: number, durationMs: number) {
  return Number.isFinite(bytes) && bytes >= 0
    ? bytes / (durationMs / 1000)
    : undefined;
}

function chartData(buckets: NetworkResult["buckets"] = []) {
  const series = buckets
    .filter(
      ({ startMs, endMs }) =>
        Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs,
    )
    .map(({ startMs, endMs, sentBytes, receivedBytes }) => ({
      startMs,
      endMs,
      sentBytes: rate(sentBytes, endMs - startMs),
      receivedBytes: rate(receivedBytes, endMs - startMs),
    }))
    .sort((a, b) => a.startMs - b.startMs);
  const peaks: Partial<Traffic> = {};
  let endMs = -Infinity;
  for (const bucket of series) {
    endMs = Math.max(endMs, bucket.endMs);
    for (const { key } of directions) {
      const value = bucket[key];
      if (value != null && Number.isFinite(value))
        peaks[key] = Math.max(peaks[key] ?? value, value);
    }
  }
  const startMs = series[0]?.startMs;
  const maxRate = Math.max(peaks.sentBytes ?? 0, peaks.receivedBytes ?? 0);
  return { series, peaks, startMs, endMs, maxRate };
}

function NetworkChart({ data }: { data: ReturnType<typeof chartData> }) {
  const { series, peaks, startMs, endMs, maxRate } = data;
  if (
    startMs == null ||
    (peaks.sentBytes == null && peaks.receivedBytes == null)
  )
    return <p>没有可绘制的速率数据。</p>;
  const x = (ms: number) => 6 + ((ms - startMs) / (endMs - startMs)) * 588;
  const y = (value: number) => 104 - (maxRate > 0 ? value / maxRate : 0) * 98;
  const path = (key: keyof Traffic) => {
    let lastEnd: number | undefined;
    const commands: string[] = [];
    for (const bucket of series) {
      const value = bucket[key];
      if (value == null || !Number.isFinite(value)) {
        lastEnd = undefined;
        continue;
      }
      const startX = x(bucket.startMs);
      const valueY = y(value);
      commands.push(
        `${lastEnd === bucket.startMs ? "L" : "M"} ${startX} ${valueY} H ${x(bucket.endMs)}`,
      );
      lastEnd = bucket.endMs;
    }
    return commands.join(" ");
  };
  return (
    <figure className="ad-memory-chart">
      <svg viewBox="0 0 600 110" role="img" aria-label="发送和接收速率趋势图">
        <path
          d="M 6 6 V 106 H 594"
          fill="none"
          stroke="currentColor"
          opacity={0.25}
        />
        {directions.map(({ key }, index) => (
          <path
            key={key}
            d={path(key)}
            fill="none"
            stroke="currentColor"
            strokeWidth={index ? 1.5 : 3}
            strokeDasharray={index ? "6 4" : undefined}
            opacity={index ? 1 : 0.5}
          />
        ))}
      </svg>
      <figcaption>
        实线：发送；虚线：接收。纵轴 0–{formatBytes(maxRate, false, true)}；
        横轴 {amountFormatter.format(startMs / 1000)}–
        {amountFormatter.format(endMs / 1000)} 秒（相对 ETL 开始）。
        每一段表示该时段的平均速率，峰值是这些平均速率的最大值；空白处未提供速率数据。
      </figcaption>
    </figure>
  );
}

export function NetworkDetails({ result }: { result?: NetworkResult }) {
  const data = result?.available ? chartData(result.buckets) : undefined;
  return (
    <section className="ad-card" aria-label="网络流量">
      <h2>网络流量</h2>
      <Warnings warnings={result?.warnings} />
      {!result || !data ? (
        <p>
          {result
            ? "该进程在所选区间没有可用的网络事件，不能据此判断流量为零。"
            : "尚未取得网络分析结果。"}
        </p>
      ) : (
        <>
          <dl className="ad-overview">
            {directions.map(({ key, label }) => (
              <React.Fragment key={key}>
                <dt>{label}总量</dt>
                <dd>
                  <ByteValue value={result[key]} />
                </dd>
                <dt>{label}峰值速率</dt>
                <dd>{formatBytes(data.peaks[key], false, true)}</dd>
              </React.Fragment>
            ))}
          </dl>
          <NetworkChart data={data} />
          {result.peers?.length ? (
            <div
              className="ad-profiler-table-wrap"
              role="region"
              aria-label="网络主要对端表滚动区"
              tabIndex={0}
            >
              <table className="ad-profiler-table" aria-label="网络主要对端">
                <caption>主要对端</caption>
                <thead>
                  <tr>
                    <th scope="col">远端地址</th>
                    <th scope="col">远端端口</th>
                    <th scope="col">协议</th>
                    <th scope="col">发送</th>
                    <th scope="col">接收</th>
                  </tr>
                </thead>
                <tbody>
                  {result.peers.map((peer, index) => (
                    <tr key={index}>
                      <th scope="row">
                        <code>{peer.address || "不可用"}</code>
                      </th>
                      <td>
                        {Number.isFinite(peer.port) ? peer.port : "不可用"}
                      </td>
                      <td>{peer.protocol || "不可用"}</td>
                      <td>
                        <ByteValue value={peer.sentBytes} />
                      </td>
                      <td>
                        <ByteValue value={peer.receivedBytes} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>没有可列出的对端数据。</p>
          )}
          <p className="ad-hint">
            总量和速率仅统计该进程在所选区间内捕获到的 TCP/UDP
            事件，不显示数据内容。
          </p>
        </>
      )}
    </section>
  );
}
