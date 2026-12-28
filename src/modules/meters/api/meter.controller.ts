import { inject, injectable } from "inversify";
import type { IMeterService } from "../domain/i-meter.service.js";
import TraceDecorator from "../../../shared/monitor/traceDecorator.js";
import config from "config";
import type { NextFunction, Request, Response } from "express";
import { validateDto } from "../../../shared/utils/dto.validator.js";
import logger from "../../../shared/monitor/logger.js";
import { ApiResponse, ApiResponsePaginated, Pagination } from "../../../shared/dtos/ApiResponses.js";
import { SUCCESS } from "../../../shared/errors/errors.js";
import { Cache, InvalidateCache } from "../../../shared/cache/decorator/cache.decorators.js";
import { cacheKey, cachePattern } from "../../../shared/cache/decorator/cache-key.builder.js";
import {
  CompleteMeterDataDTO,
  CreateMeterDTO,
  DeactivateMeterDTO,
  DeleteFutureMeterDataDTO,
  MeterConsumptionDTO,
  MeterConsumptionQuery,
  MeterMapDTO,
  MeterMapQuery,
  MeterPartialQuery,
  pickMeterFilters,
  MetersDTO,
  PartialMeterDTO,
  PatchMeterDataDTO,
  UpdateFutureMeterDataDTO,
  UpdateMeterAddressDTO,
  UpdateMeterDTO,
} from "./meter.dtos.js";
/**
 * What a change to a future record shows up in: the meter's own views, and the meters tabs of the
 * sharing operation it enters or leaves.
 */
const FUTURE_RECORD_VIEWS = [
  cachePattern("meters:list", "community"),
  cachePattern("meters:map", "community"),
  cachePattern("meters:detail", "community"),
  cachePattern("meters:consumptions", "community"),
  cachePattern("sharing-op:meters", "community"),
  cachePattern("sharing-op:detail", "community"),
];
/**
 * What completing a meter shows up in: its own views (the list's tag and filter, the map's filter),
 * the meters tabs of its sharing operation, whose rows show its address and number, and the
 * community dashboard's count of incomplete meters.
 */
const COMPLETED_METER_VIEWS = [
  cachePattern("meters:list", "community"),
  cachePattern("meters:map", "community"),
  cachePattern("meters:detail", "community"),
  cachePattern("sharing-op:meters", "community"),
  // Its "incomplete meters" tile, so that it agrees at once with the list it opens. The dashboard's
  // key has no suffix, so it is dropped by its exact key: the pattern `…:c:<id>:*` misses it.
  cacheKey("communities:dashboard", "community"),
];
const meterControllerTraceDecorator = new TraceDecorator(config.get("microservice_name"));

@injectable()
export class MeterController {
  constructor(@inject("MeterService") private readonly meterService: IMeterService) {}

  /**
   * Retrieves a paginated list of meters.
   * @param req - Express request object. Query: MeterPartialQuery.
   * @param res - Express response object. Returns list of PartialMeterDTO.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("getMetersList", { url: "/meters/", method: "get" })
  @Cache(cacheKey("meters:list", "community", (req) => JSON.stringify(req.query)), 60)
  async getMetersList(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const queryObject = await validateDto(MeterPartialQuery, req.query);
    const [result, pagination]: [PartialMeterDTO[], Pagination] = await this.meterService.getMetersList(queryObject);
    logger.info("Meters list successfully retrieved");
    res.status(200).json(new ApiResponsePaginated<PartialMeterDTO[]>(result, pagination, SUCCESS));
  }

  /**
   * Every plottable meter of the active community, for the map view.
   *
   * The cache key is built from `pickMeterFilters` rather than the raw query:
   * that drops page/limit (which the map ignores, so paging the list must not
   * mint a second entry for identical data) and fixes the key order, so
   * `?city=X&EAN=Y` and `?EAN=Y&city=X` share one entry.
   */
  @meterControllerTraceDecorator.traceSpan("getMetersMap", { url: "/meters/map", method: "get" })
  @Cache(cacheKey("meters:map", "community", (req) => JSON.stringify(pickMeterFilters(req.query))), 60)
  async getMetersMap(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const queryObject = await validateDto(MeterMapQuery, req.query);
    const result = await this.meterService.getMetersMap(queryObject);
    logger.info({ plotted: result.points.length, truncated: result.truncated }, "Meters map successfully retrieved");
    res.status(200).json(new ApiResponse<MeterMapDTO>(result, SUCCESS));
  }

  /**
   * Retrieves details of a specific meter by EAN or ID (implementation dependent, usually EAN or internal ID).
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns MetersDTO.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("getMeter", { url: "/meters/:id", method: "get" })
  @Cache(cacheKey("meters:detail", "community", (req) => req.params.id), 60)
  async getMeter(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const result: MetersDTO = await this.meterService.getMeter(req.params.id);
    logger.info("Meter successfully retrieved");
    res.status(200).json(new ApiResponse<MetersDTO>(result, SUCCESS));
  }

  /**
   * Retrieves consumption data for a specific meter.
   * @param req - Express request object. Params: id. Query: MeterConsumptionQuery.
   * @param res - Express response object. Returns MeterConsumptionDTO.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("getMeterConsumptions", { url: "/meters/:id/consumptions", method: "get" })
  @Cache(cacheKey("meters:consumptions", "community", (req) => req.params.id + ":" + JSON.stringify(req.query)), 60)
  async getMeterConsumptions(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const query_consumptions = await validateDto(MeterConsumptionQuery, req.query);
    const result: MeterConsumptionDTO = await this.meterService.getMeterConsumptions(req.params.id, query_consumptions);
    logger.info("Meter consumptions successfully retrieved");
    res.status(200).json(new ApiResponse<MeterConsumptionDTO>(result, SUCCESS));
  }

  /**
   * Downloads consumption data for a specific meter as an Excel file.
   * @param req - Express request object. Params: id. Query: MeterConsumptionQuery.
   * @param res - Express response object. Returns Buffer (Excel file).
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("downloadMeterConsumptions", { url: "/meters/:id/consumptions/download", method: "get" })
  async downloadMeterConsumptions(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const query_consumptions = await validateDto(MeterConsumptionQuery, req.query);
    const buffer: Buffer = await this.meterService.downloadMeterConsumptions(req.params.id, query_consumptions);
    logger.info("Sharing operation consumptions successfully download");
    const filenameBase = req.t("download_meter_consumptions.download_name", { ns: "meter" }) + ".xlsx";
    res.setHeader("Content-Disposition", `attachment; filename=${filenameBase}`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  }

  /**
   * Creates a new meter.
   * @param req - Express request object. Body: CreateMeterDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("addMeter", { url: "/meters/", method: "post" })
  @InvalidateCache([cachePattern("meters:list", "community"), cachePattern("meters:map", "community")])
  async addMeter(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const new_meter = await validateDto(CreateMeterDTO, req.body);
    await this.meterService.addMeter(new_meter);
    logger.info("Meter added");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Update a meter.
   * @param req - Express request object. Body: CreateMeterDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("updateMeter", { url: "/meters/", method: "put" })
  @InvalidateCache([cachePattern("meters:list", "community"), cachePattern("meters:map", "community"), cachePattern("meters:detail", "community")])
  async updateMeter(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const updated_meter = await validateDto(UpdateMeterDTO, req.body);
    await this.meterService.updateMeter(updated_meter);
    logger.info("Meter updated");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Repairs a meter's address without touching its configuration.
   *
   * Same cache invalidation as a full update: the address is on the list row,
   * the map point and the detail view.
   */
  @meterControllerTraceDecorator.traceSpan("updateMeterAddress", { url: "/meters/address", method: "patch" })
  @InvalidateCache([cachePattern("meters:list", "community"), cachePattern("meters:map", "community"), cachePattern("meters:detail", "community")])
  async updateMeterAddress(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const update = await validateDto(UpdateMeterAddressDTO, req.body);
    await this.meterService.updateMeterAddress(update);
    logger.info({ operation: "updateMeterAddress", EAN: update.EAN }, "Meter address repaired");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Updates/Patches meter data configuration for a specific period.
   * @param req - Express request object. Body: PatchMeterDataDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("patchMeterData", { url: "/meters/data", method: "patch" })
  @InvalidateCache([
    cachePattern("meters:list", "community"),
    // Status, holder and operation are all on the map point, so every one of
    // these mutations can change what the map shows.
    cachePattern("meters:map", "community"),
    cachePattern("meters:detail", "community"),
    cachePattern("meters:consumptions", "community"),
  ])
  async patchMeterData(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const patched_meter_data = await validateDto(PatchMeterDataDTO, req.body);
    await this.meterService.patchMeterData(patched_meter_data);
    logger.info("Meter data patched");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Deactivates a meter by appending an INACTIVE configuration starting on the given date.
   * @param req - Express request object. Body: DeactivateMeterDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("deactivateMeter", { url: "/meters/data/deactivate", method: "patch" })
  @InvalidateCache([
    cachePattern("meters:list", "community"),
    // Status, holder and operation are all on the map point, so every one of
    // these mutations can change what the map shows.
    cachePattern("meters:map", "community"),
    cachePattern("meters:detail", "community"),
    cachePattern("meters:consumptions", "community"),
  ])
  async deactivateMeter(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const deactivate_meter = await validateDto(DeactivateMeterDTO, req.body);
    await this.meterService.deactivateMeter(deactivate_meter);
    logger.info("Meter deactivated");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Edits a meter data configuration that has not started yet, its start date included.
   * @param req - Express request object. Body: UpdateFutureMeterDataDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("updateFutureMeterData", { url: "/meters/data/future", method: "patch" })
  @InvalidateCache(FUTURE_RECORD_VIEWS)
  async updateFutureMeterData(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const updated_meter_data = await validateDto(UpdateFutureMeterDataDTO, req.body);
    await this.meterService.updateFutureMeterData(updated_meter_data);
    logger.info("Future meter data updated");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Fills fields that are empty on a meter and on its reference record, without creating a period.
   * @param req - Express request object. Body: CompleteMeterDataDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("completeMeterData", { url: "/meters/data/complete", method: "patch" })
  @InvalidateCache(COMPLETED_METER_VIEWS)
  async completeMeterData(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const complete = await validateDto(CompleteMeterDataDTO, req.body);
    await this.meterService.completeMeterData(complete);
    logger.info("Meter completed");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Deletes a meter data configuration that has not started yet.
   * @param req - Express request object. Body: DeleteFutureMeterDataDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("deleteLatestMeterData", { url: "/meters/data/delete", method: "patch" })
  @InvalidateCache(FUTURE_RECORD_VIEWS)
  async deleteLatestMeterData(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const deleted_meter_data = await validateDto(DeleteFutureMeterDataDTO, req.body);
    await this.meterService.deleteLatestMeterData(deleted_meter_data);
    logger.info("Meter data deleted");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Deletes a meter.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @meterControllerTraceDecorator.traceSpan("patchMeterData", { url: "/meters/:id", method: "delete" })
  @InvalidateCache([
    cachePattern("meters:list", "community"),
    // Status, holder and operation are all on the map point, so every one of
    // these mutations can change what the map shows.
    cachePattern("meters:map", "community"),
    cachePattern("meters:detail", "community"),
    cachePattern("meters:consumptions", "community"),
  ])
  async deleteMeter(req: Request, res: Response, _next: NextFunction): Promise<void> {
    await this.meterService.deleteMeter(req.params.id);
    logger.info("Meter deleted");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }
}
