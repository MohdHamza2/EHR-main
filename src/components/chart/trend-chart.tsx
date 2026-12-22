"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface TrendPoint {
  label: string;
  systolicBp?: number;
  diastolicBp?: number;
  heartRate?: number;
}

/** Blood pressure and heart rate over time. Series differ by dash pattern as well as colour. */
export function TrendChart({ data }: { data: TrendPoint[] }) {
  return (
    <div className="h-64 w-full" role="img" aria-label="Line chart of systolic and diastolic blood pressure and heart rate over time. The same values are in the table below.">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="#e2e8f0" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 12 }} />
          <YAxis tick={{ fontSize: 12 }} domain={["auto", "auto"]} />
          <Tooltip />
          <Legend />
          <Line name="Systolic (mmHg)" dataKey="systolicBp" stroke="#1d4ed8" strokeWidth={2} connectNulls isAnimationActive={false} />
          <Line name="Diastolic (mmHg)" dataKey="diastolicBp" stroke="#0f766e" strokeWidth={2} strokeDasharray="6 3" connectNulls isAnimationActive={false} />
          <Line name="Heart rate (/min)" dataKey="heartRate" stroke="#b45309" strokeWidth={2} strokeDasharray="2 3" connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
