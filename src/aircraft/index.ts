import type { AircraftFactory, AircraftId, AircraftVisual } from '../contracts';
import { AIRCRAFT_CONFIGS, AIRCRAFT_LIST } from './configs';
import { ArcadeFlightModel } from './ArcadeFlightModel';
import { createMig29Visual } from './mig29';
import { createAn2Visual } from './an2';

export {
  AIRCRAFT_CONFIGS,
  AIRCRAFT_LIST,
  AIRCRAFT_RESPONSE_TUNING,
  MIG29_CONFIG,
  MIG29_RESPONSE_TUNING,
  AN2_CONFIG,
  AN2_RESPONSE_TUNING,
  type AircraftResponseTuning,
} from './configs';
export { ArcadeFlightModel, attitudeToQuat, wrapAngle } from './ArcadeFlightModel';
export { createMig29Visual } from './mig29';
export { createAn2Visual } from './an2';

export function createAircraftFactory(): AircraftFactory {
  const flightModel = new ArcadeFlightModel();

  return {
    configs: AIRCRAFT_CONFIGS,
    list: AIRCRAFT_LIST,
    flightModel,
    createVisual(id: AircraftId): AircraftVisual {
      switch (id) {
        case 'mig29':
          return createMig29Visual();
        case 'an2':
          return createAn2Visual();
      }
    },
  };
}

export const aircraftFactory: AircraftFactory = createAircraftFactory();
