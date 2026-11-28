import { readFileSync } from 'node:fs';

export interface Part {
  mpn: string;
  lcscId: string;
  description: string;
  category: string;
  footprint: string;
  value: string;
  stock: number;
  priceUsd: number;
}

export class PartsCatalog {
  private parts: Part[];

  private constructor(parts: Part[]) {
    this.parts = parts;
  }

  static async fromFile(path: string): Promise<PartsCatalog> {
    const data = JSON.parse(readFileSync(path, 'utf8')) as Part[];
    return new PartsCatalog(data);
  }

  get size(): number {
    return this.parts.length;
  }

  search(query: string, limit = 20): Part[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return this.parts
      .filter((p) =>
        [p.mpn, p.description, p.value, p.lcscId, p.category]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
      .slice(0, limit);
  }

  getByMpn(mpn: string): Part | undefined {
    return this.parts.find((p) => p.mpn.toLowerCase() === mpn.toLowerCase());
  }
}