const nombre = new Intl.NumberFormat("fr", { maximumFractionDigits: 1 });

/** Écrit une taille de fichier : « 512 o », « 1,5 ko », « 25 Mo ». */
export function ecrireTaille(octets: number) {
  if (octets < 1024) return `${octets} o`;
  if (octets < 1024 * 1024) return `${nombre.format(octets / 1024)} ko`;
  return `${nombre.format(octets / (1024 * 1024))} Mo`;
}
