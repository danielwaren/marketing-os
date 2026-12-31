// Fechas y horas en la zona del negocio.
export function localNow(timezone: string, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value])
  );

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

export function toUtc(
  date: string,
  time: string,
  timezone: string
) {
  const guess = new Date(`${date}T${time}:00Z`);
  const local = localNow(timezone, guess);
  const offset =
    new Date(`${local.date}T${local.time}:00Z`).getTime() -
    guess.getTime();

  return new Date(guess.getTime() - offset);
}

export function addDays(date: string, days: number) {
  const next = new Date(`${date}T12:00:00Z`);

  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function dayNumber(date: string) {
  return Math.floor(
    new Date(`${date}T00:00:00Z`).getTime() / 86_400_000
  );
}

// "hoy a las 12:30", "mañana a las 18:00", "el 4 de enero a las 18:00".
export function describe(
  moment: Date | string,
  timezone: string,
  now = new Date()
) {
  const target = localNow(timezone, new Date(moment));

  return `${describeDate(
    target.date,
    localNow(timezone, now).date
  )} a las ${target.time}`;
}

export function describeDate(date: string, today: string) {
  if (date === today) return "hoy";
  if (date === addDays(today, 1)) return "mañana";

  return `el ${new Intl.DateTimeFormat("es-CL", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`))}`;
}
