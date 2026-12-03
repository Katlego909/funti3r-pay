/** What the KYC wizard collects: one section per step (the tax and bank step has two). */
export interface KYCFormData {
  identity: {
    fullName: string;
    legalName: string;
    dateOfBirth: string;
    nationality: string;
    countryOfResidence: string;
  };
  governmentId: {
    idType: 'passport' | 'national_id' | 'driver_license';
    idNumber: string;
    issueDate: string;
    expiryDate: string;
    country: string;
  };
  address: {
    streetAddress: string;
    city: string;
    stateProvince: string;
    postalCode: string;
    country: string;
  };
  taxInfo: {
    taxId: string;
    taxResidencyCountry: string;
  };
  bankAccount: {
    bankName: string;
    accountHolderName: string;
    accountNumber: string;
    iban?: string;
    swiftCode?: string;
    currency: string;
  };
}

/** Writes one field of one section. */
export type KycChange = (section: keyof KYCFormData, field: string, value: string) => void;

/** What every step component takes: the whole form, and how to change it. */
export interface KycStepProps {
  data: KYCFormData;
  onChange: KycChange;
}

export const INITIAL_KYC_DATA: KYCFormData = {
  identity: {
    fullName: '',
    legalName: '',
    dateOfBirth: '',
    nationality: '',
    countryOfResidence: '',
  },
  governmentId: {
    idType: 'passport',
    idNumber: '',
    issueDate: '',
    expiryDate: '',
    country: '',
  },
  address: {
    streetAddress: '',
    city: '',
    stateProvince: '',
    postalCode: '',
    country: '',
  },
  taxInfo: {
    taxId: '',
    taxResidencyCountry: '',
  },
  bankAccount: {
    bankName: '',
    accountHolderName: '',
    accountNumber: '',
    iban: '',
    swiftCode: '',
    currency: 'USD',
  },
};

export const KYC_STEPS = [
  { number: 1, title: 'Identity' },
  { number: 2, title: 'Government ID' },
  { number: 3, title: 'Address' },
  { number: 4, title: 'Tax & Bank' },
] as const;

/** Every field marked with * on the given step must be non-empty before advancing. */
export function isStepValid(step: number, data: KYCFormData): boolean {
  switch (step) {
    case 1:
      return !!(
        data.identity.fullName.trim() &&
        data.identity.legalName.trim() &&
        data.identity.dateOfBirth &&
        data.identity.nationality &&
        data.identity.countryOfResidence
      );
    case 2:
      return !!(
        data.governmentId.idNumber.trim() &&
        data.governmentId.issueDate &&
        data.governmentId.expiryDate &&
        data.governmentId.country
      );
    case 3:
      return !!(
        data.address.streetAddress.trim() &&
        data.address.city.trim() &&
        data.address.stateProvince.trim() &&
        data.address.postalCode.trim() &&
        data.address.country
      );
    case 4:
      return !!(
        data.taxInfo.taxId.trim() &&
        data.taxInfo.taxResidencyCountry &&
        data.bankAccount.bankName.trim() &&
        data.bankAccount.accountHolderName.trim() &&
        data.bankAccount.accountNumber.trim() &&
        data.bankAccount.currency
      );
    default:
      return true;
  }
}
