import type { BiomeId, BiomeMeta, BiomeWorld, WorldFactory } from '../contracts';
import { createEuropeanCityWorld, EUROPEAN_CITY_META } from './biomes/europeanCity';
import { createSiberianTundraWorld, SIBERIAN_TUNDRA_META } from './biomes/siberianTundra';
import { createNorthernLevantWorld, NORTHERN_LEVANT_META } from './biomes/northernLevant';

const BIOME_LIST: readonly BiomeMeta[] = [
  EUROPEAN_CITY_META,
  SIBERIAN_TUNDRA_META,
  NORTHERN_LEVANT_META,
];

const BIOME_META_MAP: Readonly<Record<BiomeId, BiomeMeta>> = {
  'european-city': EUROPEAN_CITY_META,
  'siberian-tundra': SIBERIAN_TUNDRA_META,
  'northern-levant': NORTHERN_LEVANT_META,
};

export function createWorldFactory(): WorldFactory {
  return {
    list: BIOME_LIST,
    getMeta(id: BiomeId): BiomeMeta {
      return BIOME_META_MAP[id];
    },
    createWorld(id: BiomeId): BiomeWorld {
      switch (id) {
        case 'european-city':
          return createEuropeanCityWorld();
        case 'siberian-tundra':
          return createSiberianTundraWorld();
        case 'northern-levant':
          return createNorthernLevantWorld();
      }
    },
  };
}

export const worldFactory: WorldFactory = createWorldFactory();

export { EUROPEAN_CITY_META, SIBERIAN_TUNDRA_META, NORTHERN_LEVANT_META };
export { mulberry32, SeededRNG, fbm2D, fbm2D01, ridge2D } from './prng';
export {
  CORRIDOR_HALF_WIDTH,
  TERRAIN_SEGS_X,
  TERRAIN_SEGS_Z,
  sampleForestDensity,
  createTerrainMeshSampler,
} from './terrain';
export {
  createTerrainDetailTexture,
  createFacadeTexture,
  createRoofTexture,
  createBuildingAtlasTexture,
  createWaterRippleTexture,
  createBaikalIceTexture,
  createRoadAtlasTexture,
  createVegetationAtlasTexture,
} from './proceduralTextures';
export { buildRoadNetworkMesh, smoothPath, totalRoadLength, ROAD_HEIGHT_OFFSET_M } from './roads';
export {
  buildBroadleafTreeGeometry,
  buildConiferTreeGeometry,
  buildUmbrellaTreeGeometry,
  buildShrubGeometry,
} from './vegetation';
