import { normalizar } from './extraer.js';

const MESES: Record<string, number> = {
  ene: 1,
  enero: 1,
  jan: 1,
  january: 1,
  feb: 2,
  febrero: 2,
  february: 2,
  mar: 3,
  marzo: 3,
  march: 3,
  abr: 4,
  abril: 4,
  apr: 4,
  april: 4,
  may: 5,
  mayo: 5,
  jun: 6,
  junio: 6,
  june: 6,
  jul: 7,
  julio: 7,
  july: 7,
  ago: 8,
  agosto: 8,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  septiembre: 9,
  setiembre: 9,
  september: 9,
  oct: 10,
  octubre: 10,
  october: 10,
  nov: 11,
  noviembre: 11,
  november: 11,
  dic: 12,
  diciembre: 12,
  dec: 12,
  december: 12,
};

function fechaValida(a: number, m: number, d: number): string | null {
  const anio = a < 100 ? 2000 + a : a;
  if (anio < 2020 || anio > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const f = new Date(Date.UTC(anio, m - 1, d));
  if (f.getUTCMonth() !== m - 1) return null;
  return `${anio}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Primera fecha de un texto. `diaPrimero`: en español «5/12/25» es 5 de diciembre;
 * en inglés (EE. UU.) es 12 de mayo, salvo que el primer número pase de 12.
 */
export function fechaDe(texto: string, diaPrimero: boolean): string | null {
  const t = normalizar(texto).replace(/\./g, ' ');
  const candidatos: { pos: number; fecha: string | null }[] = [];
  for (const m of t.matchAll(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/g)) {
    candidatos.push({ pos: m.index!, fecha: fechaValida(+m[1]!, +m[2]!, +m[3]!) });
  }
  for (const m of t.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2}|20\d\d)\b/g)) {
    const x = +m[1]!;
    const y = +m[2]!;
    const dp = x > 12 ? true : y > 12 ? false : diaPrimero;
    candidatos.push({
      pos: m.index!,
      fecha: dp ? fechaValida(+m[3]!, y, x) : fechaValida(+m[3]!, x, y),
    });
  }
  // «15 de diciembre de 2026», «15 dic 2026», «15 December 2026».
  for (const m of t.matchAll(/\b(\d{1,2})(?:\s+de)?\s+([a-z]{3,10})(?:\s+de)?,?\s+(20\d\d)\b/g)) {
    const mes = MESES[m[2]!];
    if (mes) candidatos.push({ pos: m.index!, fecha: fechaValida(+m[3]!, mes, +m[1]!) });
  }
  // «December 15, 2026», «Dec 15 2026».
  for (const m of t.matchAll(/\b([a-z]{3,10})\s+(\d{1,2}),?\s+(20\d\d)\b/g)) {
    const mes = MESES[m[1]!];
    if (mes) candidatos.push({ pos: m.index!, fecha: fechaValida(+m[3]!, mes, +m[2]!) });
  }
  const valido = candidatos.filter((c) => c.fecha).sort((a, b) => a.pos - b.pos)[0];
  return valido?.fecha ?? null;
}
