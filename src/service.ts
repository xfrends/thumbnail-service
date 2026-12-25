import { direct, draw } from './ai.ts';
import { BASE, withCleanLogos, type Brand, type Design } from './brand.ts';
import { AppError } from './errors.ts';
import { renderCard } from './render.ts';
import type { Settings } from './settings.ts';
import type { Store, Thumbnail } from './store.ts';
import { findTemplate } from './templates.ts';

export type VersionInput = { template?: string; headline?: string; comment?: string; from?: number };
export type CreateInput = { title: string; summary?: string; category?: string; tags?: string[]; template?: string; brand?: string | (Partial<Design> & { name: string }) };

const template = (id: string) => {
  const found = findTemplate(id);
  if (!found) throw new AppError(422, `Template "${id}" not found`);
  return found;
};

export class ThumbnailService {
  private settings: Settings;
  private store: Store;
  constructor(settings: Settings, store: Store) { this.settings = settings; this.store = store; }

  get(id: number): Thumbnail {
    const thumbnail = this.store.get(id);
    if (!thumbnail) throw new AppError(404, 'Thumbnail not found');
    return thumbnail;
  }

  version(thumbnail: Thumbnail, number?: number) {
    const found = number === undefined ? thumbnail.versions.at(-1) : thumbnail.versions.find((item) => item.version === number);
    if (!found) throw new AppError(404, 'Version not found');
    return found;
  }

  brand(id: string): Brand {
    const brand = this.store.brand(id);
    if (!brand) throw new AppError(404, `Brand "${id}" not found`);
    return brand;
  }

  /** A saved brand by id, one described in the request, or the default. */
  private async resolveBrand(brand: CreateInput['brand']): Promise<{ brand_id: string | null; design: Design }> {
    if (typeof brand === 'object') return { brand_id: null, design: { ...BASE, ...await withCleanLogos(brand) } };
    const { id, is_default: _default, ...design } = brand === undefined ? this.store.brand()! : this.brand(brand);
    return { brand_id: id, design };
  }

  async create(input: CreateInput): Promise<Thumbnail> {
    const { brand_id, design } = await this.resolveBrand(input.brand);
    const chosen = template(input.template ?? design.default_template);
    const id = this.store.create({ title: input.title, summary: input.summary || null, category: input.category || 'Blog', tags: input.tags ?? [], brand_id, design });
    try {
      return await this.addVersion(id, { template: chosen.id });
    } catch (error) {
      await this.store.remove(this.get(id)); // nothing to review without a first version
      throw error;
    }
  }

  /**
   * A comment goes through the text model; a changed template or headline alone only re-renders. The picture is
   * drawn again when its description or background changes, or when a comment changed nothing else ("try another one").
   */
  async addVersion(id: number, input: VersionInput): Promise<Thumbnail> {
    const thumbnail = this.get(id);
    const base = thumbnail.versions.length ? this.version(thumbnail, input.from) : null;
    if (base && !input.comment && !input.template && !input.headline) throw new AppError(422, 'Provide comment, template, or headline');
    const chosen = template(input.template ?? base?.template ?? 'split');
    const { ai } = this.settings;
    // A saved brand is read again, so a new version follows changes to it.
    const design: Design = (thumbnail.brand_id && this.store.brand(thumbnail.brand_id)) || thumbnail.design;

    let headline = base?.headline ?? thumbnail.title;
    let scene = base?.scene ?? null;
    let art = base?.art ?? null;
    let artTone = base?.art_tone ?? null;

    if (input.comment && base) {
      const plan = await direct(ai, thumbnail, design, chosen.tone ?? 'dark', { scene, headline }, input.comment);
      const sameText = plan.headline === headline;
      headline = plan.headline;
      if (chosen.tone) {
        if (plan.scene !== scene || (sameText && chosen.id === base.template && !input.headline)) art = null;
        scene = plan.scene;
      }
    }
    if (input.headline) headline = input.headline;

    let bytes: Buffer | null = null;
    if (chosen.tone) {
      scene ??= (await direct(ai, thumbnail, design, chosen.tone)).scene;
      if (art && artTone === chosen.tone) bytes = await this.store.readFile(art);
      else {
        bytes = await draw(ai, scene, design, chosen.tone);
        art = null;
        artTone = chosen.tone;
      }
    }
    const card = await renderCard(chosen, { headline, category: thumbnail.category, design, art: bytes });
    if (bytes && !art) art = await this.store.saveFile(bytes, 'jpg');
    this.store.addVersion(id, {
      template: chosen.id, headline, scene, comment: input.comment ?? null, from_version: base?.version ?? null,
      card: await this.store.saveFile(card, 'png'), art, art_tone: art ? artTone : null,
    });
    return this.get(id);
  }

  async remove(id: number) { await this.store.remove(this.get(id)); }
}
