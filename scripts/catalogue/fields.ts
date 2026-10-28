import type { FieldMapping } from "./types.ts";
import { isEmpty, normKey } from "./util.ts";

/**
 * Built-in source column / key names for each canonical field, in priority order. Keys are
 * compared after normKey() (lower-case, letters and digits only), so "Product Name", "product_name"
 * and "g:product-name" all match "productname". Nested keys join with no separator
 * ("offers.price" -> "offersprice"). Extend per source with --mapping instead of editing this.
 */
export const ALIASES: Record<string, string[]> = {
  name: ["name", "productname", "title", "producttitle"],
  url: ["url", "producturl", "link", "canonical", "sourceurl", "pageurl"],
  sku: ["sku", "mpn", "gtin", "gtin13", "itemnumber", "articlenumber", "productcode"],
  sourceId: ["sourceid", "productid", "id", "identifier", "itemid"],
  familyId: ["familyid", "productfamilyid", "itemgroupid", "groupid", "parentid", "parentsku", "productgroupid"],
  variantLabel: ["variantlabel", "variantname", "optionlabel"],
  productType: ["producttypelabel", "kind", "itemtype", "softwaretype"],
  publisher: ["publisher", "publishername", "brand", "brandname", "manufacturer", "manufacturername", "vendor", "seller"],
  category: ["category", "categoryname", "categorypath", "categories", "maincategory", "producttype", "googleproductcategory", "breadcrumb"],
  subcategory: ["subcategory", "subcategoryname", "subcat"],

  price: ["price", "currentprice", "sellingprice", "finalprice", "offersprice", "offerslowprice", "pricevalue"],
  listPrice: ["listprice", "originalprice", "regularprice", "rrp", "msrp", "oldprice", "compareatprice", "wasprice"],
  salePrice: ["saleprice", "specialprice", "discountedprice", "offerprice"],
  discount: ["discountpercent", "discountpercentage", "discount", "savings"],
  currency: ["currency", "pricecurrency", "offerspricecurrency", "currencycode"],
  subscriptionPrice: ["subscriptionprice", "recurringprice", "renewalprice", "monthlyprice", "yearlyprice"],
  priceLabel: ["pricelabel", "pricenote", "pricetext"],
  vatClass: ["vatclass", "vatrate", "taxclass", "taxrate", "vatcategory"],

  shortDescription: ["shortdescription", "summary", "excerpt", "subtitle", "tagline", "teaser"],
  description: ["description", "fulldescription", "longdescription", "body", "content", "overview", "productdescription"],
  features: ["features", "keyfeatures", "highlights", "sellingpoints", "benefits", "bulletpoints"],
  included: ["included", "whatsincluded", "inthebox", "packagecontents", "scopeofdelivery"],
  specifications: ["specifications", "specs", "technicalspecifications", "additionalproperty"],
  requirements: ["systemrequirements", "requirements"],
  minRequirements: ["minimumrequirements", "minrequirements", "minimumsystemrequirements"],
  recRequirements: ["recommendedrequirements", "recrequirements", "recommendedsystemrequirements"],
  notes: ["importantnotes", "notes", "note", "disclaimer"],
  activation: ["activation", "activationmethod", "activationinfo", "activationinstructions", "howtoactivate"],

  licenceType: ["licencetype", "licensetype", "licensemodel", "licencemodel", "license", "licence"],
  edition: ["edition", "variant", "version_edition"],
  version: ["version", "softwareversion", "release"],
  duration: ["duration", "licenceduration", "licenseduration", "term", "licenceterm", "licenseterm", "period", "validity", "subscriptionterm"],
  termMonths: ["termmonths", "durationmonths", "months"],
  devices: ["devices", "numberofdevices", "devicecount", "pcs", "numberofpcs", "installations", "seats"],
  users: ["users", "numberofusers", "usercount"],

  platform: ["platform", "operatingsystem", "operatingsystems", "os", "supportedos", "compatibility", "compatibleplatforms"],
  architecture: ["architecture", "arch", "bits"],
  region: ["region", "activationregion", "regionrestriction", "country", "countries", "market", "availableregion", "validin"],
  language: ["language", "languages", "inlanguage"],

  availability: ["availability", "stockstatus", "stock", "instock", "offersavailability"],
  quantity: ["quantity", "stockquantity", "unitsinstock", "inventory", "inventorylevel"],
  delivery: ["delivery", "deliveryinfo", "deliverytime", "digitaldelivery", "shipping"],

  image: ["image", "imageurl", "mainimage", "primaryimage", "imagelink", "photo", "thumbnail", "offersimage"],
  gallery: ["images", "gallery", "galleryimages", "additionalimages", "additionalimagelink", "imagelinks", "imageurls"],
  imageLocal: ["localimage", "imagepath", "localpath", "localimagepath"],
  imageAlt: ["imagealt", "alttext"],
  imageRights: ["imagerights", "imageauthorized", "imageauthorised", "assetrights"],
  imageRightsRef: ["imagerightsref", "imagelicence", "imagelicense", "rightsreference"],

  badges: ["badges", "badge", "labels", "label", "tags", "promotionallabels", "promotion"],
  featured: ["featured", "isfeatured"],
  bestseller: ["bestseller", "isbestseller"],
  onSale: ["onsale", "sale", "isonsale", "deal"],

  related: ["relatedids", "relatedproducts", "related"],
  recommended: ["recommendedids", "recommendedproducts", "recommended", "crosssells"],
  bundles: ["bundleids", "bundleitems", "bundles", "bundlewith"],
  upgrades: ["upgradeids", "upgradesto", "upgrades", "upgradepaths"],

  variants: ["variants", "variations", "hasvariant", "options"],
  offers: ["offers"],
};

export type PropertyMap = Map<string, unknown>;

/**
 * Flattens a raw record into normalised keys. Objects are registered both whole (for
 * specifications) and key by key with joined names. A one-element array of objects is
 * treated as the object (schema.org "offers": [{...}]).
 */
export function toPropertyMap(record: Record<string, unknown>): PropertyMap {
  const map: PropertyMap = new Map();
  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [k, v0] of Object.entries(obj)) {
      const key = normKey(prefix + k);
      if (!key) continue;
      const v = Array.isArray(v0) && v0.length === 1 && typeof v0[0] === "object" && v0[0] !== null && !Array.isArray(v0[0]) ? v0[0] : v0;
      if (!map.has(key)) map.set(key, v);
      if (typeof v === "object" && v !== null && !Array.isArray(v)) walk(v as Record<string, unknown>, prefix + k);
    }
  };
  walk(record, "");
  return map;
}

/** Fields whose value may legitimately be an object; for the rest an object means "look at its children". */
const OBJECT_FIELDS = new Set(["specifications", "variants", "offers"]);
const isPlainObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

export function pick(map: PropertyMap, field: string, mapping: FieldMapping = {}): unknown {
  const names = [...(mapping[field] ?? []).map(normKey), ...(ALIASES[field] ?? [])];
  for (const n of names) {
    const v = map.get(n);
    if (isEmpty(v) || (isPlainObject(v) && !OBJECT_FIELDS.has(field))) continue;
    return v;
  }
  return undefined;
}
