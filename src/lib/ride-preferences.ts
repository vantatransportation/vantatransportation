/** Complimentary ride preferences. Never priced: nothing here is read by the fare or payment code. Pure: no imports. */
export const TEMPERATURE_OPTIONS = [
  { value: "none", label: "No preference" },
  { value: "cool", label: "Cool" },
  { value: "warm", label: "Warm" },
] as const;

export type Temperature = (typeof TEMPERATURE_OPTIONS)[number]["value"];
export interface RidePreferences { temperature: Temperature; quietRide: boolean; helpWithBags: boolean }

/** Anything missing or unrecognised falls back to the default. */
export function parseRidePreferences(temperature: unknown, quietRide: unknown, helpWithBags: unknown): RidePreferences {
  return {
    temperature: TEMPERATURE_OPTIONS.find((o) => o.value === temperature)?.value ?? "none",
    quietRide: quietRide === true,
    helpWithBags: helpWithBags === true,
  };
}

export const temperatureLabel = (value: unknown) => TEMPERATURE_OPTIONS.find((o) => o.value === value)?.label ?? "No preference";
