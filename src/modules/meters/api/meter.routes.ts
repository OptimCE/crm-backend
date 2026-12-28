import express from "express";
import { MeterController } from "./meter.controller.js";
import { lazyController } from "../../../container/lazy-controller.js";
import { idChecker } from "../../../shared/middlewares/user.check.middleware.js";
import { communityIdChecker } from "../../../shared/middlewares/community.check.middleware.js";
import { roleChecker } from "../../../shared/middlewares/role.middleware.js";
import { Role } from "../../../shared/dtos/role.js";

export const meter_router = express.Router();
const meter_controller = lazyController<MeterController>(MeterController);

// GET (/) : Get a partial list of meters
meter_router.get(
  "/",
  /* #swagger.summary = 'Get a partial list of meters'
       #swagger.tags = ['Meters']
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/MeterPartialQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterListSuccess' }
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
  meter_controller.getMetersList.bind(meter_controller),
);
// GET (/map) : Every plottable meter of the active community.
//
// MUST stay above `GET /:id`. Express matches in registration order, so after
// it this request becomes `req.params.id === "map"` and 400s with a confusing
// "meter not found" instead of returning the map.
meter_router.get(
  "/map",
  /* #swagger.summary = 'Get every plottable meter of the active community (capped, not paginated)'
       #swagger.tags = ['Meters']
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/MeterMapQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterMapSuccess' }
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
  meter_controller.getMetersMap.bind(meter_controller),
);
// GET (/:id) : Get a detailed meter
meter_router.get(
  "/:id",
  /* #swagger.summary = 'Get a detailed meter'
       #swagger.tags = ['Meters']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/MeterId' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterGetSuccess' }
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
  meter_controller.getMeter.bind(meter_controller),
);
// GET (/:id/consumptions) : Get the consumption of a meter
meter_router.get(
  "/:id/consumptions",
  /* #swagger.summary = 'Get the consumption of a meter'
       #swagger.tags = ['Meters']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/MeterId' }
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/MeterConsumptionQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterConsumptionsGetSuccess' }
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
  meter_controller.getMeterConsumptions.bind(meter_controller),
);
// Get (/:id/consumptions/download): Download the consumption of a meter
meter_router.get(
  "/:id/consumptions/download",
  /* #swagger.summary = 'Download the consumption of a meter'
       #swagger.tags = ['Meters']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/MeterId' }
       #swagger.parameters['filters'] = { $ref: '#/components/parameters/MeterConsumptionQuery' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterConsumptionsDownloadSuccess' }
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
  meter_controller.downloadMeterConsumptions.bind(meter_controller),
);
// POST (/) : Add a new meter
meter_router.post(
  "/",
  /* #swagger.summary = 'Add a new meter'
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/CreateMeterDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterAddSuccess' }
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
  meter_controller.addMeter.bind(meter_controller),
);

// PUT (/): Update meter
meter_router.put(
  "/",
  /* #swagger.summary = 'Update a meter'
   #swagger.tags = ['Meters']
   #swagger.requestBody = {
       required: true,
       content: {
           "application/json": {
               schema: { $ref: "#/components/schemas/UpdateMeterDTO" }
           }
       }
   }
   #swagger.responses[200] = { $ref: '#/components/responses/MeterAddSuccess' }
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
  meter_controller.updateMeter.bind(meter_controller),
);
// Patch (/data): Patch meter data
// Patch (/address) : repair a meter's address, touching nothing else.
//
// Separate from PUT /meters/, which is a full replace: the repair dialog is fed
// by the meters LIST, which carries no meter_number / tarif_group /
// phases_number / reading_frequency, and echoing guessed values back would
// silently overwrite real configuration.
meter_router.patch(
  "/address",
  /* #swagger.summary = "Repair a meter's address without changing its configuration"
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
            required: true,
            content: {
                "application/json": {
                    schema: { $ref: '#/components/schemas/UpdateMeterAddressDTO' }
                }
            }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/SuccessMessage' }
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
  meter_controller.updateMeterAddress.bind(meter_controller),
);

meter_router.patch(
  "/data",
  /* #swagger.summary = 'Patch meter data'
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/PatchMeterDataDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterDataPatchSuccess' }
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
  meter_controller.patchMeterData.bind(meter_controller),
);
// PATCH (/data/deactivate): Deactivate a meter (append an INACTIVE record from a date)
meter_router.patch(
  "/data/deactivate",
  /* #swagger.summary = 'Deactivate a meter'
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/DeactivateMeterDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterDataPatchSuccess' }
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
  meter_controller.deactivateMeter.bind(meter_controller),
);
// PATCH (/data/future): Edit a meter data record that has not started yet, its start date included, or
// correct the start date of one that has
meter_router.patch(
  "/data/future",
  /* #swagger.summary = 'Edit a future meter data record, or correct the start date of a started one'
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/UpdateFutureMeterDataDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterDataPatchSuccess' }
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
  meter_controller.updateFutureMeterData.bind(meter_controller),
);
// PATCH (/data/complete): Fill the empty fields of a meter and of its record in force, without a new period
meter_router.patch(
  "/data/complete",
  /* #swagger.summary = 'Complete a meter: fill its empty fields, without creating a period'
       #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/CompleteMeterDataDTO" }
               }
           }
       }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterDataPatchSuccess' }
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
  meter_controller.completeMeterData.bind(meter_controller),
);
// PATCH (/data/delete): Delete a future meter data
meter_router.patch(
  "/data/delete",
  /* #swagger.summary = 'Delete a future meter data'
     #swagger.tags = ['Meters']
       #swagger.requestBody = {
           required: true,
           content: {
               "application/json": {
                   schema: { $ref: "#/components/schemas/DeleteFutureMeterDataDTO" }
               }
           }
       }
     #swagger.responses[200] = { $ref: '#/components/responses/MeterDeleteSuccess' }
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
  meter_controller.deleteLatestMeterData.bind(meter_controller),
);
// DELETE (/:id): Delete a meter
meter_router.delete(
  "/:id",
  /* #swagger.summary = 'Delete a meter'
       #swagger.tags = ['Meters']
       #swagger.parameters['id'] = { $ref: '#/components/parameters/MeterId' }
       #swagger.responses[200] = { $ref: '#/components/responses/MeterDeleteSuccess' }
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
  meter_controller.deleteMeter.bind(meter_controller),
);
