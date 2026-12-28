import { jest } from "@jest/globals";
import type { IMeterRepository } from "../../src/modules/meters/domain/i-meter.repository.js";

export function createMockMeterRepository(): jest.Mocked<IMeterRepository> {
  return {
    addMeterConsumptions: jest.fn(),
    addMeterData: jest.fn(),
    areMetersInCommunity: jest.fn(),
    lockTimelines: jest.fn(),
    isEanRegistered: jest.fn(),
    createMeter: jest.fn(),
    deleteMeter: jest.fn(),
    getLastMeterData: jest.fn(),
    countActiveMeterDataForMember: jest.fn(),
    getMeter: jest.fn(),
    getMeterConsumptions: jest.fn(),
    getMetersList: jest.fn(),
    activePreviousInactiveMeterData: jest.fn(),
    deleteMeterData: jest.fn(),
    getMeterData: jest.fn(),
    updateMeter: jest.fn(),
    updateMeterAddress: jest.fn(),
    getMetersMap: jest.fn(),
    recordMembershipAfterDeletion: jest.fn(),
    getMeterDataNeighbours: jest.fn(),
    updateFutureMeterData: jest.fn(),
    // A list asks for its rows' reference records: none unless a test says otherwise.
    getOpenRecords: jest.fn(async () => new Map()) as jest.Mocked<IMeterRepository>["getOpenRecords"],
    completeMeterDataRecord: jest.fn(),
  };
}
