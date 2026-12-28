export enum SharingOperationType {
  LOCAL = 1,
  CER = 2,
  CEC = 3,
}

export enum SharingKeyStatus {
  APPROVED = 1,
  PENDING = 2,
  REJECTED = 3,
}

/**
 * Why a CER covers more than one commune. In Wallonia the energy shared within a
 * renewable energy community must stay "à proximité" of its production
 * installations (décret électricité, art. 35quindecies), and article 24 of the AGW
 * of 17 March 2023 accepts exactly these grounds for going past a single commune.
 *
 * Declarative: the CRM records the ground the community relies on, it does not
 * check the grid topology or the distance of a wind turbine.
 */
export enum ProximityBasis {
  /** Every connection point is downstream of the same high-voltage substation (art. 24, 2°). */
  HV_SUBSTATION = 1,
  /** A production installation lies on several communes (art. 24, 1°, a). */
  INSTALLATION_ACROSS_MUNICIPALITIES = 2,
  /** A wind turbine within nine kilometres of an adjacent commune (art. 24, 1°, b). */
  WIND_TURBINE_NEARBY = 3,
}
