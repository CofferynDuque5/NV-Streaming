/** 22 → "10 p. m.", 0 → "12 a. m.", 12 → "12 m.". */
export const horaTexto = (h: number): string =>
  h === 12 ? '12 m.' : `${h % 12 || 12} ${h < 12 ? 'a. m.' : 'p. m.'}`;
