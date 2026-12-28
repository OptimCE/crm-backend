import type { AddressDTO } from "./address.dtos.js";
import type { Address } from "./address.models.js";

export function toAddressDTO(address: Address): AddressDTO;
/** A record whose address nobody has filled in yet (a member created with the bare core) answers `null`. */
export function toAddressDTO(address: Address | null | undefined): AddressDTO | null;
export function toAddressDTO(address: Address | null | undefined): AddressDTO | null {
  if (!address) return null;
  return {
    city: address.city,
    number: address.number,
    street: address.street,
    postcode: address.postcode,
    supplement: address.supplement,
    country: address.country,
    id: address.id,
    latitude: address.latitude,
    longitude: address.longitude,
    geo_precision: address.geo_precision,
  };
}
