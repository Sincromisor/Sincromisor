import type { VRM } from "@pixiv/three-vrm";
import { type Material, Mesh } from "three";

/**
 * 輪郭線を必ず維持する保護部位のトークン一覧。
 * 顔・目・眉・口・髪・眼鏡・頭・首・肌（頭部頂点が混在し得る胴体肌を含む）は、
 * 見た目の印象や表情の視認性に直結するため、衣服系トークンより優先して常に保護する。
 */
const PROTECTED_OUTLINE_TOKENS = new Set([
    "face",
    "mouth",
    "eye",
    "eyes",
    "eyelash",
    "eyelashes",
    "eyeline",
    "eyebrow",
    "eyebrows",
    "brow",
    "brows",
    "iris",
    "sclera",
    "pupil",
    "cheek",
    "cheeks",
    "lip",
    "lips",
    "tongue",
    "teeth",
    "tooth",
    "hair",
    "ahoge",
    "bangs",
    "braid",
    "ponytail",
    "head",
    "ear",
    "ears",
    "neck",
    "skin",
    "body",
    "glasses",
    "eyewear",
    "megane",
    "goggles",
    "lens",
    "frame",
    "monocle",
]);

/**
 * 保護部位に該当しない場合に限り、負荷軽減のため輪郭線を省略できる衣服・靴系のトークン一覧。
 * 判定が曖昧な材質名や未知の共有材質は省略せず安全側に保持する。
 */
const REDUCIBLE_OUTLINE_TOKENS = new Set([
    "cloth",
    "clothes",
    "clothing",
    "tops",
    "top",
    "bottoms",
    "bottom",
    "shirt",
    "blouse",
    "jacket",
    "coat",
    "uniform",
    "skirt",
    "pants",
    "trousers",
    "dress",
    "onepiece",
    "sweater",
    "cardigan",
    "hoodie",
    "vest",
    "tie",
    "necktie",
    "ribbon",
    "collar",
    "sleeve",
    "sleeves",
    "socks",
    "sock",
    "stockings",
    "tights",
    "shoes",
    "shoe",
    "boots",
    "boot",
    "sneakers",
    "sneaker",
    "gloves",
    "glove",
    "scarf",
    "cape",
    "cloak",
    "apron",
    "belt",
    "bag",
]);

/** 材質名から `(Outline)`・`(Instance)`・VRoid数値接頭辞を除き、単語トークンへ正規化する。 */
export function tokenizeOutlineMaterialName(name: string): string[] {
    const stripped = name
        .replace(/\(outline\)/gi, " ")
        .replace(/\(instance\)/gi, " ")
        .replace(/^N\d+_\d+_\d+_/i, "")
        // camelCase 境界（例: HairBack / GlassesLowFrame）と英字・数字境界（例: Hair01_Cloth）を分割する。
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([a-z])([0-9])/gi, "$1 $2")
        .replace(/([0-9])([a-z])/gi, "$1 $2");
    return stripped
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length > 0);
}

/** 対象材質が `three-vrm` の生成した輪郭線用材質（`isOutline === true`）かを判定する。 */
export function isOutlineMaterial(material: Material): boolean {
    return "isOutline" in material && material.isOutline === true;
}

/**
 * 輪郭線材質が品質低下時に省略可能な衣服・靴系材質かを判定する。
 *
 * - `isOutline === true` 以外の表面材質は絶対に対象外とする。
 * - 顔・髪・眼鏡・肌など保護部位トークンを1つでも含む場合は常に保持（false）する。
 * - 衣服・靴系トークンが明確に含まれる場合だけ省略候補（true）とする。
 */
export function isReducibleOutlineMaterial(material: Material): boolean {
    if (!isOutlineMaterial(material)) return false;
    const tokens = tokenizeOutlineMaterialName(material.name);
    if (tokens.length === 0) return false;
    if (tokens.some((token) => PROTECTED_OUTLINE_TOKENS.has(token))) return false;
    return tokens.some((token) => REDUCIBLE_OUTLINE_TOKENS.has(token));
}

/** VRM に含まれる全輪郭材質をオブジェクト参照単位で重複なく収集する。 */
function collectOutlineMaterials(vrm: VRM): Material[] {
    const seen = new Set<Material>();
    for (const material of vrm.materials ?? []) {
        if (isOutlineMaterial(material)) seen.add(material);
    }
    vrm.scene.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
            if (material && isOutlineMaterial(material)) seen.add(material);
        }
    });
    return [...seen];
}

/**
 * 採用中 VRM の輪郭材質の元の `visible` 状態を保持し、品質段階に応じて衣服・靴などの輪郭だけを
 * 安全に非表示・復元する。表面材質・モーフ・モデル全体の可視状態には一切触れない。
 */
export class VrmOutlineQualityController {
    private readonly originals = new Map<Material, boolean>();
    private readonly reducible = new Set<Material>();
    private omitSecondaryOutlines = false;

    /**
     * 採用モデルを切り替える。交換前のモデル材質は必ず元の `visible` へ戻して参照を解放し、
     * 新モデルには現在の品質段階を初回描画前に適用する。
     */
    setModel(vrm: VRM | undefined): void {
        this.restore();
        if (!vrm) return;
        for (const material of collectOutlineMaterials(vrm)) {
            this.originals.set(material, material.visible);
            if (isReducibleOutlineMaterial(material)) {
                this.reducible.add(material);
            }
        }
        this.apply();
    }

    /** 顔・髪・眼鏡以外の衣服・靴系輪郭線の省略有無を切り替える。 */
    setOmitSecondaryOutlines(omit: boolean): void {
        if (this.omitSecondaryOutlines === omit) return;
        this.omitSecondaryOutlines = omit;
        this.apply();
    }

    /** 現在モデルに省略効果が実際に生じる（元から可視の）省略候補輪郭が 1 つ以上あるかを返す。 */
    hasReducibleOutlines(): boolean {
        for (const material of this.reducible) {
            if (this.originals.get(material) === true) return true;
        }
        return false;
    }

    /** 現在の品質制御により非表示にしている輪郭材質数を返す（元から非表示の材質は数えない）。 */
    getOmittedOutlineCount(): number {
        if (!this.omitSecondaryOutlines) return 0;
        let count = 0;
        for (const material of this.reducible) {
            if (this.originals.get(material) === true) count += 1;
        }
        return count;
    }

    /** 保持している全輪郭材質の `visible` を元の作者設定へ復元し、モデル参照を解放する。 */
    restore(): void {
        for (const [material, originalVisible] of this.originals) {
            material.visible = originalVisible;
        }
        this.originals.clear();
        this.reducible.clear();
    }

    private apply(): void {
        for (const material of this.reducible) {
            const originalVisible = this.originals.get(material) ?? true;
            material.visible = this.omitSecondaryOutlines ? false : originalVisible;
        }
    }
}
