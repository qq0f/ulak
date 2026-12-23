// Offline sunrise / sunset / civil dusk calculator (zero external dependency).
// Based on NOAA solar equations (accurate within ~1-2 minutes for trekking daylight planning).

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function dayOfYear(date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const diff = date - start;
  return Math.floor(diff / 86400000);
}

function solarEventMinutesUTC(date, lat, lon, zenithDeg, isSunrise) {
  const n = dayOfYear(date);
  const lngHour = lon / 15;
  const t = isSunrise ? n + (6 - lngHour) / 24 : n + (18 - lngHour) / 24;

  const M = 0.9856 * t - 3.289;
  let L = M + 1.916 * Math.sin(M * DEG) + 0.02 * Math.sin(2 * M * DEG) + 282.634;
  L = ((L % 360) + 360) % 360;

  let RA = Math.atan(0.91764 * Math.tan(L * DEG)) * RAD;
  RA = ((RA % 360) + 360) % 360;

  const Lquad = Math.floor(L / 90) * 90;
  const RAquad = Math.floor(RA / 90) * 90;
  RA = (RA + (Lquad - RAquad)) / 15;

  const sinDec = 0.39782 * Math.sin(L * DEG);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(zenithDeg * DEG) - sinDec * Math.sin(lat * DEG)) / (cosDec * Math.cos(lat * DEG));

  if (cosH > 1 || cosH < -1) return null; // Polar night / midnight sun

  let H = isSunrise ? 360 - Math.acos(cosH) * RAD : Math.acos(cosH) * RAD;
  H /= 15;

  const T = H + RA - 0.06571 * t - 6.622;
  let UT = T - lngHour;
  UT = ((UT % 24) + 24) % 24;
  return UT * 60;
}

function formatClock(totalMinutesUTC, tzOffsetMinutes) {
  if (totalMinutesUTC === null) return '--:--';
  const local = ((totalMinutesUTC + tzOffsetMinutes) % 1440 + 1440) % 1440;
  const h = Math.floor(local / 60);
  const m = Math.round(local % 60);
  const hh = h === 24 ? '00' : String(h).padStart(2, '0');
  const mm = m === 60 ? '00' : String(m).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Returns sunrise, sunset, civilDusk and daylightHours for a given Date and lat/lon.
 * Uses local timezone offset inferred from browser Date or explicit tzOffsetMinutes.
 */
export function getSunTimes(date, lat, lon, tzOffsetMinutes = null) {
  const safeDate = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const offset = tzOffsetMinutes !== null ? tzOffsetMinutes : -date.getTimezoneOffset();

  const riseMin = solarEventMinutesUTC(safeDate, lat, lon, 90.833, true);
  const setMin = solarEventMinutesUTC(safeDate, lat, lon, 90.833, false);
  const duskMin = solarEventMinutesUTC(safeDate, lat, lon, 96, false);

  let daylightHours = null;
  if (riseMin !== null && setMin !== null) {
    daylightHours = ((setMin - riseMin) + 1440) % 1440 / 60;
  }

  return {
    sunrise: formatClock(riseMin, offset),
    sunset: formatClock(setMin, offset),
    civilDusk: formatClock(duskMin, offset),
    daylightHours: daylightHours !== null ? Number(daylightHours.toFixed(1)) : null,
    sunriseMinLocal: riseMin !== null ? ((riseMin + offset) % 1440 + 1440) % 1440 : null,
    sunsetMinLocal: setMin !== null ? ((setMin + offset) % 1440 + 1440) % 1440 : null,
  };
}
