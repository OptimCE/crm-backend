import { describe, expect, it } from "@jest/globals";
import { validateDto } from "../../../src/shared/utils/dto.validator.js";
import { AppError } from "../../../src/shared/middlewares/error.middleware.js";
import { CompleteMeterDataDTO, CreateMeterDTO, UpdateMeterDTO } from "../../../src/modules/meters/api/meter.dtos.js";
import { METER_ERRORS } from "../../../src/modules/meters/shared/meter.errors.js";
import { GLOBAL_ERRORS } from "../../../src/shared/errors/errors.js";
import { meterMissingFields, referenceRecord } from "../../../src/shared/meter/completeness.js";
import type { MeterData } from "../../../src/modules/meters/domain/meter.models.js";
import type { Member } from "../../../src/modules/members/domain/member.models.js";
import {
  ClientType,
  InjectionStatus,
  MeterDataStatus,
  MeterRate,
  ProductionChain,
  ReadingFrequency,
  TarifGroup,
} from "../../../src/modules/meters/shared/meter.types.js";

const CORE = {
  EAN: "541448000000000999",
  tarif_group: TarifGroup.LOW_TENSION,
  reading_frequency: ReadingFrequency.MONTHLY,
  initial_data: { start_date: "2026-01-01", status: MeterDataStatus.WAITING_GRD, rate: MeterRate.SIMPLE, client_type: ClientType.RESIDENTIAL },
};
const ADDRESS = { street: "Rue Haute", number: "12", postcode: "1000", city: "Bruxelles" };

async function errorCode(run: Promise<unknown>): Promise<number | undefined> {
  try {
    await run;
    return undefined;
  } catch (err) {
    return (err as AppError).errorCode;
  }
}

describe("(Unit) Meter — the core only", () => {
  it("creates a meter from the core only: meter number, address and phases are left out", async () => {
    const dto = await validateDto(CreateMeterDTO, CORE);
    expect(dto.meter_number).toBeUndefined();
    expect(dto.address).toBeUndefined();
    expect(dto.phases_number).toBeUndefined();
  });

  it("turns what a form leaves blank into null, never into '' or 0", async () => {
    const dto = await validateDto(CreateMeterDTO, {
      ...CORE,
      meter_number: "   ",
      phases_number: "",
      address: { street: " ", number: "", postcode: "", city: "" },
      initial_data: { ...CORE.initial_data, grd: "  " },
    });
    expect(dto.meter_number).toBeNull();
    expect(dto.phases_number).toBeNull();
    expect(dto.address).toBeNull();
    expect(dto.initial_data.grd).toBeNull();
  });

  it("still requires each field of the core", async () => {
    for (const field of ["tarif_group", "reading_frequency"] as const) {
      const body: Record<string, unknown> = { ...CORE };
      delete body[field];
      expect(await errorCode(validateDto(CreateMeterDTO, body))).not.toBeUndefined();
    }
    for (const field of ["start_date", "rate", "client_type"] as const) {
      const initial_data: Record<string, unknown> = { ...CORE.initial_data };
      delete initial_data[field];
      expect(await errorCode(validateDto(CreateMeterDTO, { ...CORE, initial_data }))).not.toBeUndefined();
    }
  });

  it("refuses an address given in part: it is whole or absent", async () => {
    const code = await errorCode(validateDto(CreateMeterDTO, { ...CORE, address: { ...ADDRESS, city: " " } }));
    expect(code).toBe(GLOBAL_ERRORS.GENERIC_VALIDATION.EMPTY.errorCode);
  });

  it("checks the format of what is typed: a number of phases is at least 1", async () => {
    expect(await errorCode(validateDto(CreateMeterDTO, { ...CORE, phases_number: 0 }))).toBe(
      METER_ERRORS.VALIDATION.CREATE_METER.PHASE_NUMBER_MIN_1.errorCode,
    );
    const dto = await validateDto(CreateMeterDTO, { ...CORE, phases_number: "3", meter_number: " M-1 " });
    expect(dto.phases_number).toBe(3);
    expect(dto.meter_number).toBe("M-1");
  });

  it("on an edit, leaves absent fields out, clears a blank one, and refuses a null core field", async () => {
    const dto = await validateDto(UpdateMeterDTO, { EAN: CORE.EAN, meter_number: "", phases_number: null });
    expect(dto.meter_number).toBeNull();
    expect(dto.phases_number).toBeNull();
    expect(dto.address).toBeUndefined();
    expect(dto.tarif_group).toBeUndefined();
    expect(await errorCode(validateDto(UpdateMeterDTO, { EAN: CORE.EAN, tarif_group: null }))).toBe(
      METER_ERRORS.VALIDATION.WRONG_TYPE.TARIF_GROUP.errorCode,
    );
  });

  it("on an edit, lets a legacy address through the DTO: the service checks what changed", async () => {
    // A blank street would fail CreateAddressDTO; on an edit it is the service's to judge.
    const dto = await validateDto(UpdateMeterDTO, { EAN: CORE.EAN, address: { ...ADDRESS, street: "  ", number: 7 } });
    expect(dto.address?.street).toBe("  ");
    expect(dto.address?.number).toBe("7");
  });

  it("takes the holder and the operation in the body of a completion, for the service to refuse", async () => {
    const dto = await validateDto(CompleteMeterDataDTO, { EAN: CORE.EAN, member_id: 3, grd: "ORES", total_generating_capacity: "" });
    expect(dto.member_id).toBe(3);
    expect(dto.grd).toBe("ores");
    expect(dto.total_generating_capacity).toBeNull();
  });
});

type Row = Pick<
  MeterData,
  "id" | "start_date" | "end_date" | "grd" | "member" | "injection_status" | "total_generating_capacity" | "production_chain"
>;

function row(overrides: Partial<Row>): Row {
  return {
    id: 1,
    start_date: "2026-01-01",
    end_date: null,
    grd: "ores",
    member: { id: 1 } as Member,
    injection_status: null,
    total_generating_capacity: null,
    production_chain: null,
    ...overrides,
  };
}

const COMPLETE_METER = { meter_number: "M-1", address: { street: "Rue Haute", postcode: "1000", city: "Bruxelles" } as never };

describe("(Unit) meterMissingFields", () => {
  it("finds nothing missing on a complete consumer", () => {
    expect(meterMissingFields(COMPLETE_METER, [row({})] as MeterData[])).toEqual([]);
  });

  it("names the meter's own fields, blank text included", () => {
    expect(meterMissingFields({ meter_number: " \t", address: null }, [row({})] as MeterData[])).toEqual(["address", "meter_number"]);
    expect(
      meterMissingFields({ meter_number: "M", address: { street: "", postcode: "1000", city: "X" } as never }, [row({})] as MeterData[]),
    ).toEqual(["address"]);
  });

  it("names the record's grid operator and holder", () => {
    expect(meterMissingFields(COMPLETE_METER, [row({ grd: "  ", member: null })] as MeterData[])).toEqual(["grd", "holder"]);
  });

  it("asks a producer for its injection status, power and production chain; a consumer for none", () => {
    expect(meterMissingFields(COMPLETE_METER, [row({ production_chain: ProductionChain.PHOTOVOLTAIC })] as MeterData[])).toEqual([
      "injection_status",
      "total_generating_capacity",
    ]);
    expect(
      meterMissingFields(COMPLETE_METER, [row({ injection_status: InjectionStatus.AUTOPROD_OWNER, total_generating_capacity: 0 })] as MeterData[]),
    ).toEqual(["total_generating_capacity", "production_chain"]);
    // A power of 0 alone is no production: the consumer the old forms saved with a 0.
    expect(meterMissingFields(COMPLETE_METER, [row({ total_generating_capacity: 0 })] as MeterData[])).toEqual([]);
  });

  it("judges only the meter's own fields when it has no reference record", () => {
    expect(meterMissingFields({ meter_number: null, address: null }, [])).toEqual(["address", "meter_number"]);
  });

  it("judges every open record: one to come that lacks a field counts, once", () => {
    const records = [row({ id: 1 }), row({ id: 2, start_date: "2027-01-01", grd: null }), row({ id: 3, start_date: "2028-01-01", grd: "" })];
    expect(meterMissingFields(COMPLETE_METER, records as MeterData[])).toEqual(["grd"]);
  });
});

describe("(Unit) referenceRecord", () => {
  const today = "2026-06-15";

  it("takes the record in force today", () => {
    const records = [
      row({ id: 1, start_date: "2026-01-01", end_date: "2026-03-31" }),
      row({ id: 2, start_date: "2026-04-01" }),
      row({ id: 3, start_date: "2026-09-01" }),
    ];
    expect(referenceRecord(records, today)?.id).toBe(2);
  });

  it("takes the first one to start when none has started yet", () => {
    expect(referenceRecord([row({ id: 7, start_date: "2027-01-01" }), row({ id: 6, start_date: "2026-08-01" })], today)?.id).toBe(6);
  });

  it("counts the last day of a record as in force", () => {
    expect(referenceRecord([row({ id: 4, start_date: "2026-01-01", end_date: today })], today)?.id).toBe(4);
  });

  it("has none when every record has ended", () => {
    expect(referenceRecord([row({ id: 5, start_date: "2026-01-01", end_date: "2026-06-14" })], today)).toBeNull();
    expect(referenceRecord(undefined, today)).toBeNull();
  });
});
