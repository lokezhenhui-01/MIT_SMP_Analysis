import React, { useState, useCallback, useRef } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer
} from "recharts";

const PALETTE = [
  "#00d4ff","#ff6b35","#39ff14","#ff00ff","#ffd700","#00ffcc",
  "#ff4444","#4488ff","#ffaa00","#aa00ff","#00ff88","#ff0088",
  "#88ffff","#ffff00","#ff88aa","#00aaff","#aaffaa","#ffaaff",
  "#ff8800","#00ff44","#8844ff","#ff4488","#44ff88","#ccaa00"
];

// ── PARSER ────────────────────────────────────────────────────────────
function parseFile(raw, fileName) {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = text.split("\n").map(l => l.replace(/\r/g, "").trim()).filter(l => l.length > 0);

  // Extract tool name and date from whichever line looks like "TOOLNAME DD/MM/YY"
  let toolName = fileName.replace(/\.[^.]+$/, "");
  let date = "unknown";
  for (const line of lines) {
    const m = line.match(/^(\w+)\s+(\d{2}\/\d{2}\/\d{2})\b/);
    if (m) { toolName = m[1]; date = m[2]; break; }
  }

  // A ring section header: decimal with 2+ places followed by column count e.g. "2.0000, 15"
  const isRingHeader = (line) => /^\d+\.\d{2,}\s*,\s*\d+/.test(line);

  // A data row: only digits, commas, spaces (no letters, no dots)
  const isDataRow = (line) => /^[\s\d,]+$/.test(line) && !isRingHeader(line) && line.includes(",");

  // Distinguish temp row from CPS row by median value:
  // temps are typically 20–200, CPS values are typically 400+
  const rowMedian = (vals) => {
    const s = [...vals].sort((a,b) => a-b);
    return s[Math.floor(s.length / 2)];
  };
  const isTempRow = (vals) => rowMedian(vals) < 400;

  const rings = {};
  let i = 0;

  // Skip everything before the first ring header
  while (i < lines.length && !isRingHeader(lines[i])) i++;

  while (i < lines.length) {
    if (!isRingHeader(lines[i])) { i++; continue; }

    const ringMatch = lines[i].match(/^(\d+\.\d+)\s*,\s*(\d+)/);
    const ringSize  = parseFloat(ringMatch[1]).toFixed(1);
    const numCols   = parseInt(ringMatch[2]);
    i++;

    // Collect all consecutive data rows for this ring section
    const dataRows = [];
    while (i < lines.length && !isRingHeader(lines[i])) {
      if (isDataRow(lines[i])) dataRows.push(parseRow(lines[i], numCols));
      i++;
    }

    // Structure is always: Row 1 = temps (use), Row 2 = interp temps (skip), Row 3+ = fingers
    const temps      = dataRows[0] || [];
    const fingerRows = dataRows.slice(2); // skip row 0 (temps) and row 1 (interp temps)

    if (temps.length > 0 && fingerRows.length > 0) {
      rings[ringSize] = { temps, fingers: fingerRows };
    }
  }

  return { toolName, date, rings };
}

function parseRow(line, numCols) {
  return line.split(",").map(s => parseFloat(s.trim())).filter(n => !isNaN(n)).slice(0, numCols);
}

// ── CHART DATA ────────────────────────────────────────────────────────
// Build flat [{temp, "tool|date|ring|finger": cps, ...}] for recharts
function buildChartData(files, activeTools, activeDates, activeRings, activeFingers) {
  const relevant = files.filter(f => activeTools.has(f.toolName) && activeDates.has(f.date));
  if (!relevant.length || !activeRings.size || !activeFingers.size) return [];

  // Collect all unique temps across relevant files/rings
  const tempSet = new Set();
  relevant.forEach(file => {
    [...activeRings].forEach(r => {
      (file.rings[r]?.temps || []).forEach(t => tempSet.add(t));
    });
  });
  const temps = [...tempSet].sort((a, b) => a - b);

  return temps.map(temp => {
    const point = { temp };
    relevant.forEach(file => {
      [...activeRings].forEach(r => {
        const rd = file.rings[r];
        if (!rd) return;
        const ti = rd.temps.indexOf(temp);
        if (ti === -1) return;
        const sortedFingers = [...activeFingers].sort((a, b) => a - b);
        sortedFingers.forEach(f => {
          const cps = rd.fingers[f - 1]?.[ti];
          if (cps !== undefined) {
            point[`${file.toolName}|${file.date}|${r}|${f}`] = cps;
          }
        });
      });
    });
    return point;
  });
}

// Generate a stable color + dash for each series key
function seriesStyle(key, allKeys) {
  const idx = allKeys.indexOf(key);
  const [,, ring, finger] = key.split("|");
  const color = PALETTE[(parseInt(finger) - 1) % PALETTE.length];
  
  const ringOrder = ["2.0","2.5","3.5","4.5"];
  
  return { color };
}

// ── CUSTOM TOOLTIP ────────────────────────────────────────────────────
const CustomTooltip = ({ active, payload, label, multiTool, multiDate, multiRing }) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background:"#0f1520", border:"1px solid #1e2d42", padding:"10px 14px", fontFamily:"monospace", fontSize:11, maxHeight:300, overflowY:"auto" }}>
      <div style={{ color:"#00d4ff", marginBottom:6 }}>TEMP: {label}°C</div>
      {payload.map(p => {
        const [tool, date, ring, finger] = p.dataKey.split("|");
        const parts = [`F${finger}`];
        if (multiRing)  parts.unshift(`R${ring}"`);
        if (multiDate)  parts.unshift(date);
        if (multiTool)  parts.unshift(tool);
        return (
          <div key={p.dataKey} style={{ color:p.color, lineHeight:"1.8" }}>
            {parts.join(" · ")}: {p.value} CPS
          </div>
        );
      })}
    </div>
  );
};

// ── SLICER COMPONENT ─────────────────────────────────────────────────
const Slicer = ({ label, items, active, onToggle, onAll, onNone, chipWidth = 60 }) => (
  <div>
    <div style={{ fontFamily:"monospace", fontSize:11, color:"#4a6070", letterSpacing:2, textTransform:"uppercase", marginBottom:6 }}>{label}</div>
    <div style={{ display:"flex", gap:4, marginBottom:4 }}>
      <button style={miniBtn} onClick={onAll}>ALL</button>
      <button style={miniBtn} onClick={onNone}>NONE</button>
    </div>
    <div style={{ display:"flex", flexWrap:"wrap", gap:3 }}>
      {items.map(item => (
        <button key={item} style={chipStyle(active.has(item), chipWidth)}
          onClick={e => onToggle(item, e.ctrlKey || e.metaKey)}>
          {item}
        </button>
      ))}
    </div>
  </div>
);

// ── SHARED STYLES ─────────────────────────────────────────────────────
const miniBtn = { fontFamily:"monospace", fontSize:11, padding:"3px 10px", background:"transparent", border:"1px solid #1e2d42", color:"#4a6070", cursor:"pointer" };
const chipStyle = (active, width=60) => ({
  minWidth: width, height:24, fontFamily:"monospace", fontSize:11,
  background: active ? "rgba(255,107,53,0.12)" : "transparent",
  border: `1px solid ${active ? "#ff6b35" : "#1e2d42"}`,
  color: active ? "#ff6b35" : "#4a6070",
  cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center",
  transition:"all 0.15s", padding:"0 6px",
});

// ── MAIN APP ──────────────────────────────────────────────────────────
export default function App() {
  const [files, setFiles]               = useState([]);   // parsed file objects
  const [activeTools, setActiveTools]   = useState(new Set());
  const [activeDates, setActiveDates]   = useState(new Set());
  const [activeRings, setActiveRings]   = useState(new Set());
  const [activeFingers, setActiveFingers] = useState(new Set());
  const [dragging, setDragging]         = useState(false);
  const fileRef = useRef();

  // ── FILE LOADING ────────────────────────────────────────────────────
  const processFiles = useCallback((rawFiles) => {
    const readers = [...rawFiles].map(file => new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = e => resolve(parseFile(e.target.result, file.name));
      reader.readAsText(file, "UTF-16LE");
    }));

    Promise.all(readers).then(newParsed => {
      setFiles(prev => {
        // Merge: deduplicate by toolName+date
        const existing = new Map(prev.map(f => [`${f.toolName}|${f.date}`, f]));
        newParsed.forEach(f => existing.set(`${f.toolName}|${f.date}`, f));
        const merged = [...existing.values()];

        const allTools   = [...new Set(merged.map(f => f.toolName))].sort();
        const allDates   = [...new Set(merged.map(f => f.date))].sort();
        const allRings   = [...new Set(merged.flatMap(f => Object.keys(f.rings)))].sort((a,b)=>parseFloat(a)-parseFloat(b));

        setActiveTools(new Set(allTools));
        setActiveDates(new Set(allDates));
        setActiveRings(new Set([allRings[0]]));
        setActiveFingers(new Set([1]));
        return merged;
      });
    });
  }, []);

  const onDrop = useCallback(e => {
    e.preventDefault(); setDragging(false);
    if (e.dataTransfer.files.length) processFiles(e.dataTransfer.files);
  }, [processFiles]);

  // ── SLICER TOGGLES ──────────────────────────────────────────────────
  const makeToggle = (setter) => (val, ctrl) => {
    setter(prev => {
      if (ctrl) {
        const next = new Set(prev);
        next.has(val) ? next.delete(val) : next.add(val);
        return next.size === 0 ? new Set([val]) : next;
      } else {
        if (prev.size === 1 && prev.has(val)) return prev;
        return new Set([val]);
      }
    });
  };

  const toggleTool   = makeToggle(setActiveTools);
  const toggleDate   = makeToggle(setActiveDates);
  const toggleRing   = makeToggle(setActiveRings);
  const toggleFinger = makeToggle(setActiveFingers);

  // ── DERIVED DATA ────────────────────────────────────────────────────
  const allTools   = [...new Set(files.map(f => f.toolName))].sort();
  const allDates   = [...new Set(files.map(f => f.date))].sort();
  const allRings   = [...new Set(files.flatMap(f => Object.keys(f.rings)))].sort((a,b)=>parseFloat(a)-parseFloat(b));

  const multiTool = allTools.length > 1;
  const multiDate = allDates.length > 1;

  const chartData = buildChartData(files, activeTools, activeDates, activeRings, activeFingers);

  // All series keys present in chartData
  const allKeys = chartData.length
    ? Object.keys(chartData[0]).filter(k => k !== "temp")
    : [];

  // Stats
  const allCPS = chartData.flatMap(pt => allKeys.map(k => pt[k]).filter(v => v !== undefined));
  const minCPS = allCPS.length ? Math.min(...allCPS) : 0;
  const maxCPS = allCPS.length ? Math.max(...allCPS) : 0;
  const avgCPS = allCPS.length ? (allCPS.reduce((a,b)=>a+b,0)/allCPS.length).toFixed(1) : 0;
  const yMin   = Math.floor(minCPS / 50) * 50;
  const yMax   = Math.ceil(maxCPS / 50) * 50;
  const yTicks = [];
  for (let t = yMin; t <= yMax; t += 50) yTicks.push(t);

  const hasFiles = files.length > 0;

  // ── RENDER ───────────────────────────────────────────────────────────
  return (
    <div style={{ background:"#0a0e14", minHeight:"100vh", color:"#c8d8e8", fontFamily:"'Barlow Condensed', sans-serif", fontSize:15, display:"flex", flexDirection:"column" }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=Barlow+Condensed:wght@400;600;700&display=swap');`}</style>

      {/* HEADER */}
      <div style={{ height:56, background:"#0f1520", borderBottom:"1px solid #1e2d42", display:"flex", alignItems:"center", padding:"0 24px", gap:16, flexShrink:0 }}>
        <div style={{ fontFamily:"monospace", fontSize:20, color:"#00d4ff", letterSpacing:3, textShadow:"0 0 20px rgba(0,212,255,0.5)" }}>
          MIT <span style={{ color:"#ff6b35" }}>SMP Analytics</span>
        </div>
        {files.length > 0 && (
          <div style={{ fontFamily:"monospace", fontSize:11, background:"rgba(0,212,255,0.08)", border:"1px solid rgba(0,212,255,0.3)", color:"#00d4ff", padding:"4px 12px", letterSpacing:2 }}>
            {files.length} FILE{files.length > 1 ? "S" : ""} LOADED
          </div>
        )}
        <button style={{ marginLeft:"auto", background:"transparent", border:"1px solid #00d4ff", color:"#00d4ff", fontFamily:"'Barlow Condensed',sans-serif", fontSize:13, fontWeight:600, letterSpacing:2, padding:"7px 18px", cursor:"pointer" }}
          onClick={() => fileRef.current.click()}>
          ⬆ LOAD SMP FILES
        </button>
        <input ref={fileRef} type="file" accept=".smp,.txt" multiple style={{ display:"none" }}
          onChange={e => e.target.files.length && processFiles(e.target.files)} />
      </div>

      {/* DROP ZONE — always visible */}
      <div
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => !hasFiles && fileRef.current.click()}
        style={{
          background: dragging ? "rgba(0,212,255,0.06)" : hasFiles ? "rgba(0,212,255,0.02)" : "transparent",
          border: dragging ? "2px dashed #00d4ff" : hasFiles ? "1px dashed #1e2d42" : "2px dashed #1e2d42",
          margin: hasFiles ? "12px 24px 0 24px" : 0,
          borderRadius: 2,
          padding: hasFiles ? "10px 20px" : 0,
          display:"flex", alignItems:"center", justifyContent:"center", gap:12,
          cursor: hasFiles ? "default" : "pointer",
          flexShrink: 0,
          minHeight: hasFiles ? 44 : "calc(100vh - 56px)",
          flexDirection: hasFiles ? "row" : "column",
          transition:"all 0.2s",
        }}
      >
        {!hasFiles ? (
          <>
            <div style={{ fontSize:48 }}>📁</div>
            <div style={{ fontFamily:"monospace", fontSize:22, color:"#4a6070", letterSpacing:4, textTransform:"uppercase" }}>Drop SMP Files Here</div>
            <div style={{ fontFamily:"monospace", fontSize:12, color:"#2a3a4a", letterSpacing:2 }}>supports multiple files · different tools or dates</div>
          </>
        ) : (
          <>
            <span style={{ fontFamily:"monospace", fontSize:11, color: dragging ? "#00d4ff" : "#2a4a5a", letterSpacing:2 }}>
              {dragging ? "⬇ DROP TO ADD FILES" : "📁 DRAG MORE FILES HERE TO ADD"}
            </span>
            {files.map(f => (
              <span key={`${f.toolName}|${f.date}`} style={{ fontFamily:"monospace", fontSize:10, color:"#2a4a5a", background:"rgba(0,212,255,0.05)", border:"1px solid #1a2a3a", padding:"2px 8px" }}>
                {f.toolName} · {f.date}
              </span>
            ))}
          </>
        )}
      </div>

      {/* DASHBOARD */}
      {hasFiles && (
        <div style={{ display:"flex", flexDirection:"column", flex:1, minHeight:0 }}>

          {/* CONTROLS */}
          <div style={{ background:"#0f1520", borderBottom:"1px solid #1e2d42", padding:"12px 24px", display:"flex", alignItems:"flex-start", gap:24, flexWrap:"wrap" }}>

            {multiTool && (
              <>
                <Slicer label="Tool" items={allTools} active={activeTools}
                  onToggle={toggleTool}
                  onAll={() => setActiveTools(new Set(allTools))}
                  onNone={() => setActiveTools(new Set([allTools[0]]))}
                  chipWidth={80}
                />
                <div style={{ width:1, background:"#1e2d42", alignSelf:"stretch" }} />
              </>
            )}

            {multiDate && (
              <>
                <Slicer label="Date" items={allDates} active={activeDates}
                  onToggle={toggleDate}
                  onAll={() => setActiveDates(new Set(allDates))}
                  onNone={() => setActiveDates(new Set([allDates[0]]))}
                  chipWidth={80}
                />
                <div style={{ width:1, background:"#1e2d42", alignSelf:"stretch" }} />
              </>
            )}

            <Slicer label="Ring Size" items={allRings.map(r => `${r}"`)} active={new Set([...activeRings].map(r=>`${r}"`))}
              onToggle={(val, ctrl) => toggleRing(val.replace('"',''), ctrl)}
              onAll={() => setActiveRings(new Set(allRings))}
              onNone={() => setActiveRings(new Set([allRings[0]]))}
              chipWidth={52}
            />

            <div style={{ width:1, background:"#1e2d42", alignSelf:"stretch" }} />

            <div>
              <div style={{ fontFamily:"monospace", fontSize:11, color:"#4a6070", letterSpacing:2, textTransform:"uppercase", marginBottom:6 }}>Fingers</div>
              <div style={{ display:"flex", gap:4, marginBottom:4 }}>
                <button style={miniBtn} onClick={() => setActiveFingers(new Set(Array.from({length:24},(_,i)=>i+1)))}>ALL</button>
                <button style={miniBtn} onClick={() => setActiveFingers(new Set([1]))}>NONE</button>
              </div>
              <div style={{ display:"flex", flexWrap:"wrap", gap:3, maxWidth:200 }}>
                {Array.from({length:24},(_,i)=>i+1).map(f => (
                  <button key={f} style={chipStyle(activeFingers.has(f), 30)}
                    onClick={e => toggleFinger(f, e.ctrlKey || e.metaKey)}>
                    {f}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* CHART */}
          <div style={{ flex:1, padding:"20px 24px 0 24px", minHeight:0, display:"flex", flexDirection:"column" }}>
            <div style={{ background:"#0f1520", border:"1px solid #1e2d42", flex:1, padding:"16px 16px 8px 16px", display:"flex", flexDirection:"column", minHeight:0 }}>
              <div style={{ fontFamily:"monospace", fontSize:11, color:"#4a6070", letterSpacing:3, marginBottom:10 }}>
                CPS vs TEMPERATURE
                {activeRings.size > 0 && <> · RING <span style={{ color:"#00d4ff" }}>{[...activeRings].join(", ")}"</span></>}
                {!multiTool && files[0] && <> · TOOL <span style={{ color:"#ff6b35" }}>{files[0].toolName}</span></>}
              </div>
              {allKeys.length === 0 ? (
                <div style={{ flex:1, display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"monospace", color:"#2a3a4a", fontSize:13, letterSpacing:3 }}>
                  SELECT AT LEAST ONE FINGER
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={420}>
                  <LineChart data={chartData} margin={{ top:4, right:20, left:0, bottom:40 }}>
                    <CartesianGrid stroke="#1e2d42" strokeDasharray="3 3" />
                    <XAxis dataKey="temp" type="number" domain={["dataMin","dataMax"]}
                      label={{ value:"TEMPERATURE (°C)", position:"insideBottom", offset:-10, fill:"#4a6070", fontFamily:"monospace", fontSize:10 }}
                      tick={{ fill:"#4a6070", fontFamily:"monospace", fontSize:10 }}
                      stroke="#1e2d42"
                    />
                    <YAxis domain={[yMin, yMax]} ticks={yTicks}
                      label={{ value:"CPS", angle:-90, position:"insideLeft", fill:"#4a6070", fontFamily:"monospace", fontSize:10 }}
                      tick={{ fill:"#4a6070", fontFamily:"monospace", fontSize:10 }}
                      stroke="#1e2d42" width={60}
                    />
                    <Tooltip content={<CustomTooltip multiTool={multiTool} multiDate={multiDate} multiRing={activeRings.size>1} />} />
                    <Legend verticalAlign="top" wrapperStyle={{ fontFamily:"monospace", fontSize:10, color:"#c8d8e8", paddingBottom:8 }}
                      formatter={(value) => {
                        const [tool, date, ring, finger] = value.split("|");
                        const parts = [`F${finger}`];
                        if (activeRings.size > 1) parts.unshift(`R${ring}"`);
                        if (multiDate) parts.unshift(date);
                        if (multiTool) parts.unshift(tool);
                        return parts.join(" · ");
                      }}
                    />
                    {allKeys.map(key => {
                      const { color } = seriesStyle(key, allKeys);
                      return (
                        <Line key={key} type="monotone" dataKey={key}
                          stroke={color} strokeWidth={activeFingers.size > 10 ? 1 : 1.5}
                          dot={false} activeDot={{ r:4 }}
                          isAnimationActive={false}
                        />
                      );
                    })}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* STATS */}
          <div style={{ display:"flex", borderTop:"1px solid #1e2d42", flexShrink:0 }}>
            {[
              { val: minCPS,           lbl: "Min CPS"   },
              { val: maxCPS,           lbl: "Max CPS"   },
              { val: avgCPS,           lbl: "Avg CPS"   },
              { val: maxCPS - minCPS,  lbl: "Range"     },
              { val: activeFingers.size, lbl: "Fingers" },
              { val: files.length,     lbl: "Files"     },
            ].map(({ val, lbl }) => (
              <div key={lbl} style={{ flex:1, background:"#0f1520", padding:"10px 16px", textAlign:"center", borderRight:"1px solid #1e2d42" }}>
                <div style={{ fontFamily:"monospace", fontSize:18, color:"#00d4ff", textShadow:"0 0 10px rgba(0,212,255,0.4)" }}>{val}</div>
                <div style={{ fontSize:10, color:"#4a6070", letterSpacing:2, textTransform:"uppercase", marginTop:2 }}>{lbl}</div>
              </div>
            ))}
          </div>

        </div>
      )}
    </div>
  );
}