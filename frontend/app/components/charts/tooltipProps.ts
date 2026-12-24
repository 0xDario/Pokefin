/** What Recharts injects into an element passed as Tooltip `content`. */
export interface ChartTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown; payload?: unknown }>;
  label?: string | number;
}
