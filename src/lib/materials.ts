import type { Material } from "./design";

export interface MaterialProperties {
  name: string;
  /** Printed in layers, so weaker when pulled apart across them. */
  printed: boolean;
  /** Grams per cubic centimetre. */
  density: number;
  /** Young's modulus in MPa: how hard it is to stretch or bend. */
  modulus: number;
  poisson: number;
  /** MPa. Where the material breaks or stays bent, pulled along the layers. */
  strength: number;
  /** MPa, pulled apart across the layers. Absent when it has none. */
  layerStrength?: number;
  sources: Array<string>;
}

const PRUSA_PLA = "https://prusa3d.com/file/3464944/prusament-pla-technical-data-sheet.pdf";
const PRUSA_PETG = "https://prusa3d.com/file/3464911/prusament-petg-technical-data-sheet.pdf";
const BAMBU_PLA =
  "https://wiki.bambulab.com/filament-acc/abs-asa-pc/bambu_pla_basic_technical_data_sheet.pdf";
const BAMBU_ABS =
  "https://store.bblcdn.com/s7/default/23b4cf2b83d5470bb96d19970b5f3ae8/Bambu_ABS_Technical_Data_Sheet_V3.pdf";
const ASM_6061 = "https://asm.matweb.com/search/specificmaterial.asp?bassnum=ma6061t6";

/**
 * Plastics are for solid printed bars, not raw filament. Makers disagree, most of all across the
 * layers, so where two data sheets were read the lower value is used. No sheet gives Poisson's
 * ratio for the plastics: 0.35 is a common assumption.
 */
export const MATERIAL_PROPERTIES: Record<Material, MaterialProperties> = {
  pla: {
    name: "PLA, printed solid",
    printed: true,
    density: 1.24,
    modulus: 2300, // Prusament. Bambu Lab gives 2580.
    poisson: 0.35,
    strength: 35, // Bambu Lab. Prusament gives 51.
    layerStrength: 17, // Prusament's layer adhesion. Bambu Lab gives 31, for annealed bars.
    sources: [PRUSA_PLA, BAMBU_PLA],
  },
  petg: {
    name: "PETG, printed solid",
    printed: true,
    density: 1.27,
    modulus: 1500, // Prusament. Bambu Lab gives 2780.
    poisson: 0.35,
    strength: 47, // Prusament. Bambu Lab gives 51.
    layerStrength: 18, // Prusament's layer adhesion. Bambu Lab gives 35.
    sources: [PRUSA_PETG],
  },
  abs: {
    name: "ABS, printed solid",
    printed: true,
    density: 1.05,
    modulus: 2200,
    poisson: 0.35,
    strength: 33,
    // From annealed bars. No layer adhesion figure was found, so this one is less cautious than
    // the PLA and PETG values.
    layerStrength: 28,
    sources: [BAMBU_ABS],
  },
  "aluminium-6061": {
    name: "Aluminium 6061-T6",
    printed: false,
    density: 2.7,
    modulus: 68_900,
    poisson: 0.33,
    strength: 276, // Yield: past this it stays bent.
    sources: [ASM_6061],
  },
};
