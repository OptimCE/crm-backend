import express, { type NextFunction, type Request, type Response } from "express";
import { lazyController } from "../../../container/lazy-controller.js";
import { SharingOperationController } from "./sharing_operation.controller.js";
import { idChecker } from "../../../shared/middlewares/user.check.middleware.js";
import { communityIdChecker } from "../../../shared/middlewares/community.check.middleware.js";
import { roleChecker } from "../../../shared/middlewares/role.middleware.js";
import { Role } from "../../../shared/dtos/role.js";
import multer from "multer";
import { preserveContext } from "../../../shared/middlewares/context.js";
import { AppError } from "../../../shared/middlewares/error.middleware.js";
import { SHARING_OPERATION_ERRORS } from "../shared/sharing_operation.errors.js";
import { MAX_NORMALISED_FILES } from "../shared/consumption-files/normalize.js";
import { CONSUMPTION_FILE_MAX_BYTES, CONSUMPTION_FILE_MIME_TYPES } from "./sharing_operation.dtos.js";

const upload = multer({ storage: multer.memoryStorage() });

const uploadConsumptionFiles = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_NORMALISED_FILES, fileSize: CONSUMPTION_FILE_MAX_BYTES },
  fileFilter: (_req, file, done) => {
    if (CONSUMPTION_FILE_MIME_TYPES.includes(file.mimetype)) done(null, true);
    else done(new AppError(SHARING_OPERATION_ERRORS.VALIDATION.ADD_CONSUMPTION_DATA.HAS_MIME_TYPE, 422));
  },
}).array("files");

/**
 * Receives the consumption files to normalise: one to three, 50 MB in total,
 * which is also what nginx lets through for the whole request. The announced
 * length refuses a larger request without keeping any of it in memory; a request
 * without one (chunked) is counted as it arrives, then in total.
 */
function receiveConsumptionFiles(req: Request, res: Response, next: NextFunction): void {
  const tooBig = new AppError(SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.FILES_TOO_BIG, 422);
  if (Number(req.headers["content-length"] ?? 0) > CONSUMPTION_FILE_MAX_BYTES) {
    // Read to its end and dropped: an answer sent before that resets the
    // connection, and the client never learns why.
    req.once("end", () => next(tooBig));
    req.resume();
    return;
  }
  uploadConsumptionFiles(req, res, (err: unknown) => {
    const files = (req.files ?? []) as Express.Multer.File[];
    const isMulterError = err instanceof multer.MulterError;
    if (isMulterError && err.code === "LIMIT_FILE_SIZE") next(tooBig);
    else if (isMulterError || (!err && files.length === 0)) next(new AppError(SHARING_OPERATION_ERRORS.NORMALIZE_CONSUMPTIONS.FILE_COUNT, 400));
    else if (files.reduce((total, file) => total + file.size, 0) > CONSUMPTION_FILE_MAX_BYTES) next(tooBig);
    else next(err);
  });
}

export const sharing_operation_routes = express.Router();
const sharing_operation_controller = lazyController<SharingOperationController>(SharingOperationController);

// Get (/) : Get partial list of sharing operations
sharing_operation_routes.get(
  "/",
  /* #swagger.summary = 'Get partial list of sharing operations'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/SharingOperationPartialQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationListSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperationList.bind(sharing_operation_controller),
);
// Get (/:id): Get a detailed sharing operations
sharing_operation_routes.get(
  "/:id",
  /* #swagger.summary = 'Get a detailed sharing operations'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationGetSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperation.bind(sharing_operation_controller),
);
// GET (:id/meters): Get paginated meters list of meters in the sharing operation (past, now, future or at a given date)
sharing_operation_routes.get(
  "/:id/meters",
  /* #swagger.summary = 'Get paginated meters list of meters in the sharing operation (past, now, future or at a given date)'
     #swagger.tags = ['SharingOperations']
     #swagger.parameters['filters'] = { $ref: '#/components/parameters/SharingOperationMetersQuery' }
     #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationConsumptionsGetSuccess' }
     #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
     #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
     #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
     #swagger.security = [{
          "UserIdChecker": [],
          "CommunityIdChecker": [],
          "MinRoleChecker": []
     }]
  */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperationMetersList.bind(sharing_operation_controller),
);
// GET (:id/meters): Get paginated meters list of meters in the sharing operation (past, now or future)
sharing_operation_routes.get(
  "/:id/keys",
  /* #swagger.summary = 'Get paginated historical keys list'
     #swagger.tags = ['SharingOperations']
     #swagger.parameters['filters'] = { $ref: '#/components/parameters/SharingOperationConsumptionQuery' }
     #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationConsumptionsGetSuccess' }
     #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
     #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
     #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
     #swagger.security = [{
          "UserIdChecker": [],
          "CommunityIdChecker": [],
          "MinRoleChecker": []
     }]
  */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperationKeysList.bind(sharing_operation_controller),
);
// Get (/:id/consumptions): Get consumptions information about a sharing operation
sharing_operation_routes.get(
  "/:id/consumptions",
  /* #swagger.summary = 'Get consumptions information about a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/SharingOperationConsumptionQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationConsumptionsGetSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperationConsumptions.bind(sharing_operation_controller),
);
// Get (/:id/consumptions/download): Download consumptions information about a sharing operation
sharing_operation_routes.get(
  "/:id/consumptions/download",
  /* #swagger.summary = 'Download consumptions information about a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/SharingOperationConsumptionQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationConsumptionsDownloadSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.downloadSharingOperationConsumptions.bind(sharing_operation_controller),
);
// Get (/:id/consumptions/coverage): Monthly coverage (which months already have consumption data)
sharing_operation_routes.get(
  "/:id/consumptions/coverage",
  /* #swagger.summary = 'Monthly coverage of consumption data for a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationConsumptionsGetSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.getSharingOperationConsumptionCoverage.bind(sharing_operation_controller),
);
// Post (/) : Create a new sharing operation
sharing_operation_routes.post(
  "/",
  /* #swagger.summary = 'Create a new sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/CreateSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationCreateSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.createSharingOperation.bind(sharing_operation_controller),
);
// Post (/key): Add a new key to the sharing operation
sharing_operation_routes.post(
  "/key",
  /* #swagger.summary = 'Add a new key to the sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/AddKeyToSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationAddKeySuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.addKeyToSharing.bind(sharing_operation_controller),
);
// Post (/meter): Add a new meter to the sharing operation
sharing_operation_routes.post(
  "/meter",
  /* #swagger.summary = 'Add a new meter to the sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/AddMeterToSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationAddMeterSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.addMeterToSharing.bind(sharing_operation_controller),
);
// Post (/consumptions): Upload external consumptions data
sharing_operation_routes.post(
  "/consumptions",
  /* #swagger.summary = 'Upload external consumptions data'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "multipart/form-data": {
                   schema: {
                        type: 'object',
                        properties: {
                            file: {
                                type: 'string',
                                format: 'binary',
                                description: 'Consumption file, recognised by its content: the RESA workbook (.xlsx), or either ORES file (consumption or production, .csv or .xlsx). Max size 50MB.'
                            },
                            id_sharing_operation: {
                                type: 'integer',
                                description: 'ID of the sharing operation'
                            }
                        },
                        required: ['file', 'id_sharing_operation']
                   }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationAddConsumptionsSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  preserveContext(upload.single("file")),
  sharing_operation_controller.addConsumptionDataToSharing.bind(sharing_operation_controller),
);
// Post (/consumptions/normalize): Turn consumption files into the canonical CSV, without writing anything
sharing_operation_routes.post(
  "/consumptions/normalize",
  /* #swagger.summary = 'Turn one to three consumption files into the canonical CSV'
       #swagger.description = 'Reads the files of RESA and ORES, and generic tables, and answers one CSV that the key simulation and key generation services accept with a column mapping. Every EAN of the files is kept; nothing is written. The files must cover the same period, in quarter-hours, with at most 5% of them missing, and hold at most 5 million values.'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "multipart/form-data": {
                   schema: {
                        type: 'object',
                        properties: {
                            files: {
                                type: 'array',
                                minItems: 1,
                                maxItems: 3,
                                items: { type: 'string', format: 'binary' },
                                description: 'One to three consumption files, recognised by their content: the RESA workbook (.xlsx), the ORES files (consumption and production, .csv or .xlsx), or a table with one column per series and, optionally, a first column of dates (.csv or .xlsx). Max size 50MB in total; a workbook holds at most about 2 million values.'
                            }
                        },
                        required: ['files']
                   }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationNormalizeConsumptionsSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  preserveContext(receiveConsumptionFiles),
  sharing_operation_controller.normalizeConsumptions.bind(sharing_operation_controller),
);
// Patch (/key): Change the status of a key in the sharing operation
sharing_operation_routes.patch(
  "/key",
  /* #swagger.summary = 'Change the status of a key in the sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/PatchKeyToSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationPatchKeySuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.patchKeyStatus.bind(sharing_operation_controller),
);
// Patch (/meter): Change the status of a meter in the sharing operation
sharing_operation_routes.patch(
  "/meter",
  /* #swagger.summary = 'Change the status of a meter in the sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/PatchMeterToSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationPatchMeterSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.patchMeterStatus.bind(sharing_operation_controller),
);
// Patch (/visibility): Toggle the visibility (is_public) of a sharing operation
sharing_operation_routes.patch(
  "/visibility",
  /* #swagger.summary = 'Toggle the visibility (is_public) of a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/PatchSharingOperationVisibilityDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationPatchVisibilitySuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.patchVisibility.bind(sharing_operation_controller),
);
// Put (/:id): Update editable fields (name, type, municipalities) of a sharing operation
sharing_operation_routes.put(
  "/:id",
  /* #swagger.summary = 'Update editable fields of a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/UpdateSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationUpdateSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.updateSharingOperation.bind(sharing_operation_controller),
);
// Put (/:id/municipalities): Replace the full set of municipalities linked to a sharing operation
sharing_operation_routes.put(
  "/:id/municipalities",
  /* #swagger.summary = 'Replace the full set of municipalities linked to a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/UpdateSharingOperationMunicipalitiesDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationUpdateMunicipalitiesSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.updateMunicipalities.bind(sharing_operation_controller),
);
// DELETE (/:id) : Delete a sharing operation
sharing_operation_routes.delete(
  "/:id",
  /* #swagger.summary = 'Delete a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/SharingOperationId' }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationDeleteSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.ADMIN),
  sharing_operation_controller.deleteSharingOperation.bind(sharing_operation_controller),
);
// Delete (/:id/meter): Delete a meter from a sharing operation
sharing_operation_routes.delete(
  "/:id/meter",
  /* #swagger.summary = 'Delete a meter from a sharing operation'
       #swagger.tags = ['SharingOperations']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/RemoveMeterFromSharingOperationDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SharingOperationRemoveMeterSuccess' }
       #swagger.responses[400] = { $ref: '#/components/responses/BadRequest' }
       #swagger.responses[401] = { $ref: '#/components/responses/Unauthorized' }
       #swagger.responses[403] = { $ref: '#/components/responses/Forbidden' }
       #swagger.security = [{
            "UserIdChecker": [],
            "CommunityIdChecker": [],
            "MinRoleChecker": []
       }]
    */
  idChecker(),
  communityIdChecker(),
  roleChecker(Role.GESTIONNAIRE),
  sharing_operation_controller.deleteMeterFromSharingOperation.bind(sharing_operation_controller),
);
