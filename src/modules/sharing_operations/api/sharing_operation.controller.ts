import { inject, injectable } from "inversify";
import type { ISharingOperationService } from "../domain/i-sharing_operation.service.js";
import TraceDecorator from "../../../shared/monitor/traceDecorator.js";
import config from "config";
import type { NextFunction, Request, Response } from "express";
import { validateDto } from "../../../shared/utils/dto.validator.js";
import logger from "../../../shared/monitor/logger.js";
import { ApiResponse, ApiResponsePaginated, Pagination } from "../../../shared/dtos/ApiResponses.js";
import { SUCCESS } from "../../../shared/errors/errors.js";
import {
  AddConsumptionDataDTO,
  AddKeyToSharingOperationDTO,
  AddMeterToSharingOperationDTO,
  CreateSharingOperationDTO,
  PatchKeyToSharingOperationDTO,
  PatchMeterToSharingOperationDTO,
  PatchSharingOperationVisibilityDTO,
  RemoveMeterFromSharingOperationDTO,
  SharingOpConsumptionCoverageDTO,
  SharingOpConsumptionDTO,
  SharingOperationConsumptionQuery,
  SharingOperationDTO,
  SharingOperationKeyDTO,
  SharingOperationMetersQuery,
  SharingOperationPartialDTO,
  SharingOperationPartialQuery,
  UpdateSharingOperationDTO,
  UpdateSharingOperationMunicipalitiesDTO,
} from "./sharing_operation.dtos.js";
import { PartialMeterDTO } from "../../meters/api/meter.dtos.js";
import { KeyPartialQuery } from "../../keys/api/key.dtos.js";
import { Cache, InvalidateCache } from "../../../shared/cache/decorator/cache.decorators.js";
import { cacheKey, cachePattern } from "../../../shared/cache/decorator/cache-key.builder.js";

const sharing_operationControllerTraceDecorator = new TraceDecorator(config.get("microservice_name"));
@injectable()
export class SharingOperationController {
  constructor(@inject("SharingOperationService") private readonly sharing_operationService: ISharingOperationService) {}

  /**
   * Retrieves a paginated list of sharing operations.
   * @param req - Express request object. Query: SharingOperationPartialQuery.
   * @param res - Express response object. Returns list of SharingOperationPartialDTO.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperationList", { url: "/sharing_operations/", method: "get" })
  @Cache(cacheKey("sharing-op:list", "community", (req) => JSON.stringify(req.query)), 60)
  async getSharingOperationList(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const queryObject = await validateDto(SharingOperationPartialQuery, req.query);
    const [result, pagination]: [SharingOperationPartialDTO[], Pagination] = await this.sharing_operationService.getSharingOperationList(queryObject);
    logger.info("Sharing operation list successfully retrieved");
    res.status(200).json(new ApiResponsePaginated<SharingOperationPartialDTO[]>(result, pagination, SUCCESS));
  }

  /**
   * Retrieves details of a specific sharing operation by ID.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns SharingOperationDTO.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperation", { url: "/sharing_operations/:id", method: "get" })
  @Cache(cacheKey("sharing-op:detail", "community", (req) => req.params.id), 60)
  async getSharingOperation(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const result: SharingOperationDTO = await this.sharing_operationService.getSharingOperation(+req.params.id);
    logger.info("Sharing operation successfully retrieved");
    res.status(200).json(new ApiResponse<SharingOperationDTO>(result, SUCCESS));
  }

  /**
   * Retrieves list of meters linked to a sharing operation by ID.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns SharingOperationDTO.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperationMetersList", { url: "/sharing_operations/:id/meters", method: "get" })
  @Cache(cacheKey("sharing-op:meters", "community", (req) => req.params.id + ":" + JSON.stringify(req.query)), 60)
  async getSharingOperationMetersList(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const queryObject = await validateDto(SharingOperationMetersQuery, req.query);
    const [result, pagination]: [PartialMeterDTO[], Pagination] = await this.sharing_operationService.getSharingOperationMetersList(
      +req.params.id,
      queryObject,
    );
    logger.info("Meters list successfully retrieved");
    res.status(200).json(new ApiResponsePaginated<PartialMeterDTO[]>(result, pagination, SUCCESS));
  }

  /**
   * Retrieves list of keys linked to a sharing operation by ID.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns SharingOperationDTO.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperationKeysList", { url: "/sharing_operations/:id/keys", method: "get" })
  @Cache(cacheKey("sharing-op:keys", "community", (req) => req.params.id + ":" + JSON.stringify(req.query)), 60)
  async getSharingOperationKeysList(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const queryObject = await validateDto(KeyPartialQuery, req.query);
    const [result, pagination]: [SharingOperationKeyDTO[], Pagination] = await this.sharing_operationService.getSharingOperationKeysList(
      +req.params.id,
      queryObject,
    );
    logger.info("Keys list successfully retrieved");
    res.status(200).json(new ApiResponsePaginated<SharingOperationKeyDTO[]>(result, pagination, SUCCESS));
  }

  /**
   * Retrieves consumption data for a sharing operation.
   * @param req - Express request object. Params: id. Query: SharingOperationConsumptionQuery.
   * @param res - Express response object. Returns SharingOpConsumptionDTO.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperationConsumptions", {
    url: "/sharing_operations/:id/consumptions",
    method: "get",
  })
  @Cache(cacheKey("sharing-op:consumptions", "community", (req) => req.params.id + ":" + JSON.stringify(req.query)), 60)
  async getSharingOperationConsumptions(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const query_consumptions = await validateDto(SharingOperationConsumptionQuery, req.query);
    const result: SharingOpConsumptionDTO = await this.sharing_operationService.getSharingOperationConsumption(+req.params.id, query_consumptions);
    logger.info("Sharing operation consumptions successfully retrieved");
    res.status(200).json(new ApiResponse<SharingOpConsumptionDTO>(result, SUCCESS));
  }

  /**
   * Retrieves the monthly coverage of a sharing operation's consumption data:
   * which Brussels calendar months already have data and how many rows each has.
   * Returns an empty array (HTTP 200) when the operation has no consumption data.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns SharingOpConsumptionCoverageDTO[].
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("getSharingOperationConsumptionCoverage", {
    url: "/sharing_operations/:id/consumptions/coverage",
    method: "get",
  })
  @Cache(cacheKey("sharing-op:consumptions", "community", (req) => "coverage:" + req.params.id), 60)
  async getSharingOperationConsumptionCoverage(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const result: SharingOpConsumptionCoverageDTO[] = await this.sharing_operationService.getSharingOperationConsumptionCoverage(+req.params.id);
    logger.info("Sharing operation consumption coverage successfully retrieved");
    res.status(200).json(new ApiResponse<SharingOpConsumptionCoverageDTO[]>(result, SUCCESS));
  }

  /**
   * Downloads consumption data for a sharing operation as an Excel file.
   * @param req - Express request object. Params: id. Query: SharingOperationConsumptionQuery.
   * @param res - Express response object. Returns Buffer (Excel file).
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("downloadSharingOperationConsumptions", {
    url: "/sharing_operations/:id/consumptions/download",
    method: "get",
  })
  async downloadSharingOperationConsumptions(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const query_consumptions = await validateDto(SharingOperationConsumptionQuery, req.query);
    const buffer: Buffer = await this.sharing_operationService.downloadSharingOperationConsumptions(+req.params.id, query_consumptions);
    logger.info("Sharing operation consumptions successfully download");
    res.setHeader("Content-Disposition", `attachment; filename=consommations-${req.query.id}.xlsx`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  }

  /**
   * Creates a new sharing operation.
   * @param req - Express request object. Body: CreateSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("createSharingOperation", { url: "/sharing_operations/", method: "post" })
  @InvalidateCache([
    cachePattern("sharing-op:list", "community"),
    cachePattern("communities:public-sharing-operations", "none"),
    // The public map draws the communes of public operations: a territory change moves it.
    cachePattern("communities:map", "none"),
  ])
  async createSharingOperation(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const new_sharing_operations = await validateDto(CreateSharingOperationDTO, req.body);
    await this.sharing_operationService.createSharingOperation(new_sharing_operations);
    logger.info("Sharing operation consumptions successfully created");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Replaces the full set of municipalities linked to a sharing operation.
   * @param req - Express request object. Body: UpdateSharingOperationMunicipalitiesDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("updateMunicipalities", { url: "/sharing_operations/:id/municipalities", method: "put" })
  @InvalidateCache([
    cachePattern("sharing-op:list", "community"),
    cachePattern("sharing-op:detail", "community"),
    cachePattern("communities:public-sharing-operations", "none"),
    cachePattern("communities:map", "none"),
  ])
  async updateMunicipalities(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const dto = await validateDto(UpdateSharingOperationMunicipalitiesDTO, {
      ...req.body,
      id_sharing: +req.params.id,
    });
    await this.sharing_operationService.updateMunicipalities(dto);
    logger.info("Sharing operation municipalities updated");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Updates a sharing operation's editable fields (name, type, municipalities).
   * @param req - Express request object. Params: id. Body: UpdateSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("updateSharingOperation", { url: "/sharing_operations/:id", method: "put" })
  @InvalidateCache([
    cachePattern("sharing-op:list", "community"),
    cachePattern("sharing-op:detail", "community"),
    cachePattern("communities:public-sharing-operations", "none"),
    cachePattern("communities:map", "none"),
  ])
  async updateSharingOperation(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const dto = await validateDto(UpdateSharingOperationDTO, req.body);
    await this.sharing_operationService.updateSharingOperation(+req.params.id, dto);
    logger.info("Sharing operation updated");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Adds an allocation key to a sharing operation (requests approval).
   * @param req - Express request object. Body: AddKeyToSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("addKeyToSharing", { url: "/sharing_operations/key", method: "post" })
  @InvalidateCache([cachePattern("sharing-op:keys", "community"), cachePattern("sharing-op:detail", "community")])
  async addKeyToSharing(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const new_key_to_operation = await validateDto(AddKeyToSharingOperationDTO, req.body);
    await this.sharing_operationService.addKeyToSharing(new_key_to_operation);
    logger.info("Key added to waiting in a sharing operation");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Adds meters to a sharing operation.
   * @param req - Express request object. Body: AddMeterToSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("addMeterToSharing", { url: "/sharing_operations/meter", method: "post" })
  @InvalidateCache([
    cachePattern("sharing-op:meters", "community"),
    cachePattern("sharing-op:detail", "community"),
    // The meter's own page and list show its operation and status.
    cachePattern("meters:detail", "community"),
    cachePattern("meters:list", "community"),
    cachePattern("meters:map", "community"),
  ])
  async addMeterToSharing(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const new_meters_to_operation = await validateDto(AddMeterToSharingOperationDTO, req.body);
    await this.sharing_operationService.addMeterToSharing(new_meters_to_operation);
    logger.info("Meter added to waiting in a sharing operation");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Uploads consumption data file to a sharing operation.
   * @param req - Express request object. Body: AddConsumptionDataDTO (multipart/form-data).
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("addConsumptionDataToSharing", { url: "/sharing_operations/consumptions", method: "post" })
  @InvalidateCache([cachePattern("sharing-op:consumptions", "community")])
  async addConsumptionDataToSharing(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const payload = {
      ...req.body,
      file: req.file,
    };
    const upload_consumption_data = await validateDto(AddConsumptionDataDTO, payload);
    await this.sharing_operationService.addConsumptionDataToSharing(upload_consumption_data);
    logger.info("Consumptions added to a sharing operation");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Turns one to three consumption files into the canonical CSV of the key services. Writes nothing.
   * @param req - Express request object. Files: `files` (multipart/form-data).
   * @param res - Express response object. Returns the CSV.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("normalizeConsumptions", {
    url: "/sharing_operations/consumptions/normalize",
    method: "post",
  })
  async normalizeConsumptions(req: Request, res: Response, _next: NextFunction): Promise<void> {
    // Not through validateDto: class-transformer copies every Buffer it is given,
    // up to 50 MB here. receiveConsumptionFiles has checked the files already.
    const csv = this.sharing_operationService.normalizeConsumptionFiles(req.files as Express.Multer.File[]);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.status(200).send(csv);
  }

  /**
   * Updates the status of a key in a sharing operation (e.g. approve/reject).
   * @param req - Express request object. Body: PatchKeyToSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("patchKeyStatus", { url: "/sharing_operations/key", method: "patch" })
  @InvalidateCache([cachePattern("sharing-op:keys", "community"), cachePattern("sharing-op:detail", "community")])
  async patchKeyStatus(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const patched_key_status = await validateDto(PatchKeyToSharingOperationDTO, req.body);
    await this.sharing_operationService.patchKeyStatus(patched_key_status);
    logger.info("Key linked to sharing operation patched");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Updates the status of a meter in a sharing operation.
   * @param req - Express request object. Body: PatchMeterToSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("patchMeterStatus", { url: "/sharing_operations/meter", method: "patch" })
  @InvalidateCache([
    cachePattern("sharing-op:meters", "community"),
    cachePattern("sharing-op:detail", "community"),
    // The meter's own page and list show its operation and status.
    cachePattern("meters:detail", "community"),
    cachePattern("meters:list", "community"),
    cachePattern("meters:map", "community"),
  ])
  async patchMeterStatus(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const patched_meter_status = await validateDto(PatchMeterToSharingOperationDTO, req.body);
    await this.sharing_operationService.patchMeterStatus(patched_meter_status);
    logger.info("Meter linked to sharing operation patched");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Toggles the visibility (is_public) of a sharing operation.
   * @param req - Express request object. Body: PatchSharingOperationVisibilityDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("patchVisibility", { url: "/sharing_operations/visibility", method: "patch" })
  @InvalidateCache([
    cachePattern("sharing-op:list", "community"),
    cachePattern("sharing-op:detail", "community"),
    cachePattern("communities:public-sharing-operations", "none"),
    cachePattern("communities:map", "none"),
  ])
  async patchVisibility(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const dto = await validateDto(PatchSharingOperationVisibilityDTO, req.body);
    await this.sharing_operationService.patchVisibility(dto);
    logger.info("Sharing operation visibility patched");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Deletes a sharing operation.
   * @param req - Express request object. Params: id.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("deleteSharingOperation", { url: "/sharing_operations/:id", method: "delete" })
  @InvalidateCache([
    cachePattern("sharing-op:list", "community"),
    cachePattern("sharing-op:detail", "community"),
    cachePattern("sharing-op:meters", "community"),
    cachePattern("sharing-op:keys", "community"),
    cachePattern("sharing-op:consumptions", "community"),
    cachePattern("communities:public-sharing-operations", "none"),
    cachePattern("communities:map", "none"),
    // Its meters leave it: their own page and list show the operation.
    cachePattern("meters:detail", "community"),
    cachePattern("meters:list", "community"),
    cachePattern("meters:map", "community"),
  ])
  async deleteSharingOperation(req: Request, res: Response, _next: NextFunction): Promise<void> {
    await this.sharing_operationService.deleteSharingOperation(+req.params.id);
    logger.info("Sharing operation deleted");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }

  /**
   * Removes a meter from a sharing operation.
   * @param req - Express request object. Body: RemoveMeterFromSharingOperationDTO.
   * @param res - Express response object. Returns success message.
   * @param _next - Express next middleware.
   */
  @sharing_operationControllerTraceDecorator.traceSpan("deleteMeterFromSharingOperation", { url: "/sharing_operations/:id/meter", method: "delete" })
  @InvalidateCache([
    cachePattern("sharing-op:meters", "community"),
    cachePattern("sharing-op:detail", "community"),
    // The meter's own page and list show its operation and status.
    cachePattern("meters:detail", "community"),
    cachePattern("meters:list", "community"),
    cachePattern("meters:map", "community"),
  ])
  async deleteMeterFromSharingOperation(req: Request, res: Response, _next: NextFunction): Promise<void> {
    const removed_meter_status = await validateDto(RemoveMeterFromSharingOperationDTO, req.body);
    await this.sharing_operationService.deleteMeterFromSharingOperation(removed_meter_status);
    logger.info("Meter removed from operation");
    res.status(200).json(new ApiResponse<string>("success", SUCCESS));
  }
}
