// Парки Bolt, з яких дашборд бере дані. Файл з «_» Vercel не рахує окремою функцією.
//   trad — традиційний парк (Lviv Fleet Golubkov): гроші йдуть парку
//   rent — орендний парк (ФОП Голубков О. В.): гроші йдуть напряму водіям, у касу парку не входять
export const PARKS = [
  { park: 'trad', id: 25859, name: 'Традиційний' },
  { park: 'rent', id: 387814, name: 'Орендний' },
];
// ?park=trad | rent -> один парк; без параметра -> усі
export function parksFor(q) {
  const one = PARKS.filter(p => p.park === String(q || ''));
  return one.length ? one : PARKS;
}
