import type {
  AccountType,
  CustomerIdCardType,
  CustomerRegistrationInput,
  MebaContributionCadence,
  RegistrationFormSetup
} from "@bms/shared";
import {
  CUSTOMER_ID_CARD_TYPE_OPTIONS,
  defaultRegistrationFormSetup,
  formatAccountAmount,
  formatGhanaCardInput,
  formatGhs,
  formatIdCardTypeLabel,
  MEBA_CONTRIBUTION_CADENCE_LABELS,
  MEBA_CONTROLLER_NOTICE,
  mebaControllerCardKey,
  mebaControllerPhoneKey,
  registrationFormIssue,
  registrationPayloadForSetup,
  showDailyContributionForAccountType,
  validateCustomerPhoneNumber
} from "@bms/shared";
import type {
  Branch,
  Customer,
  FieldAgentOption,
  RecentDuplicateCustomerMatch
} from "../app/api";
import {
  getCustomer,
  getRegistrationFormSetup,
  isRecentDuplicateCustomerError,
  listFieldAgents,
  lookupMebaController,
  resubmitCustomerRegistration,
  submitCustomerRegistration
} from "../app/api";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { AgentPhotoField } from "./components/AgentPhotoField";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { submitRegistrationOnlineOrQueue } from "./agentSync";
import { compressImageDataUrl, isDataUrlWithinLimit } from "../lib/imageCompress";
import { toUserFacingError } from "../lib/networkError";

function money(amount: number): string {
  return formatGhs(amount);
}

function Req() {
  return (
    <span className="field-required-star" aria-hidden="true">
      *
    </span>
  );
}

const NATIONALITY_OPTIONS = [
  "Nigerian",
  "Togolese",
  "Burkinabe",
  "Ivorian",
  "Beninese",
  "Nigerien",
  "Malian",
  "Liberian",
  "Sierra Leonean",
  "Guinean",
  "Senegalese",
  "Gambian",
  "Cameroonian",
  "Chadian",
  "Cape Verdean",
  "Guinea-Bissauan",
  "Ghanaian",
  "Kenyan",
  "South African",
  "Ethiopian",
  "Egyptian",
  "Moroccan",
  "Lebanese",
  "Indian",
  "Chinese",
  "Pakistani",
  "Syrian",
  "Turkish",
  "British",
  "American",
  "Canadian",
  "French",
  "German",
  "Dutch",
  "Italian",
  "Filipino",
  "Brazilian"
] as const;

const NATIONALITY_OPTION_SET = new Set<string>(NATIONALITY_OPTIONS);

const EMPTY_FORM = {
  fullName: "",
  email: "",
  phone: "",
  location: "",
  houseNumber: "",
  dateOfBirth: "",
  occupation: "",
  accountType: "susu" as AccountType,
  idCardType: "ghana_card" as CustomerIdCardType,
  idCardNumber: "",
  nationality: "",
  introducerName: "",
  introducerPhone: "",
  introducerRelationship: "",
  introducerGhanaCard: "",
  kinName: "",
  kinPhone: "",
  kinUseCustomerAddress: true,
  kinLocation: "",
  kinHouseNumber: "",
  dailyContributionAmount: "20",
  initialDepositAmount: "20",
  mebaCadence: "daily" as MebaContributionCadence,
  mebaTargetAmount: "",
  mebaMaturityDate: "",
  guardianName: "",
  guardianPhone: "",
  guardianRelationship: "Mother",
  guardianGhanaCard: "",
  guardianUseChildAddress: true,
  guardianLocation: "",
  guardianHouseNumber: "",
  useControllerPhone: false
};

function parseDailyContribution(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 0;
  }
  const amount = Number(trimmed);
  return Number.isFinite(amount) && amount >= 0 ? amount : 0;
}

function isValidDailyContributionInput(value: string): boolean {
  return value === "" || /^\d*\.?\d{0,2}$/.test(value);
}

type RegistrationVariant = "agent" | "office";

type Props = {
  open: boolean;
  onClose: () => void;
  onSubmitted: (customer?: Customer) => void;
  /** Field agent app (default) or branch walk-in registration on the customers page. */
  variant?: RegistrationVariant;
  defaultBranchId?: string;
  branches?: Branch[];
  /** When set, opens in "Fix & resubmit" mode for a rejected registration. */
  editCustomer?: Customer | null;
};

function formStateFromCustomer(customer: Customer): typeof EMPTY_FORM {
  const kinLoc = customer.nextOfKin?.location ?? "";
  const kinHouse = customer.nextOfKin?.houseNumber ?? "";
  const custLoc = customer.location ?? "";
  const custHouse = customer.houseNumber ?? "";
  const kinMatchesCustomer =
    !kinLoc ||
    (kinLoc.trim().toLowerCase() === custLoc.trim().toLowerCase() &&
      kinHouse.trim().toLowerCase() === custHouse.trim().toLowerCase());

  return {
    fullName: customer.fullName ?? "",
    email: customer.email ?? "",
    phone: customer.phone ?? "",
    location: custLoc,
    houseNumber: custHouse,
    dateOfBirth: customer.dateOfBirth ?? "",
    occupation: customer.occupation ?? "",
    accountType: (customer.accountType ?? "susu") as AccountType,
    idCardType: (customer.idCardType ?? "ghana_card") as CustomerIdCardType,
    idCardNumber: customer.idCardNumber ?? "",
    nationality: customer.nationality ?? "",
    introducerName: customer.kycIntroducer?.fullName ?? "",
    introducerPhone: customer.kycIntroducer?.phone ?? "",
    introducerRelationship: customer.kycIntroducer?.relationship ?? "",
    introducerGhanaCard: customer.kycIntroducer?.ghanaCardNumber ?? "",
    kinName: customer.nextOfKin?.fullName ?? "",
    kinPhone: customer.nextOfKin?.phone ?? "",
    kinUseCustomerAddress: kinMatchesCustomer,
    kinLocation: kinMatchesCustomer ? "" : kinLoc,
    kinHouseNumber: kinMatchesCustomer ? "" : kinHouse,
    dailyContributionAmount:
      customer.dailyContributionAmount > 0 ? customer.dailyContributionAmount.toFixed(2) : "0",
    initialDepositAmount:
      customer.initialDepositAmount != null && customer.initialDepositAmount > 0
        ? customer.initialDepositAmount.toFixed(2)
        : "20",
    mebaCadence: (customer.mebaDaakye?.contributionCadence ?? "daily") as MebaContributionCadence,
    mebaTargetAmount:
      customer.mebaDaakye?.targetAmount != null && customer.mebaDaakye.targetAmount > 0
        ? customer.mebaDaakye.targetAmount.toFixed(2)
        : "",
    mebaMaturityDate: customer.mebaDaakye?.maturityDate ?? "",
    guardianName: customer.mebaDaakye?.guardian.fullName ?? customer.nextOfKin?.fullName ?? "",
    guardianPhone: customer.mebaDaakye?.guardian.phone ?? customer.nextOfKin?.phone ?? "",
    guardianRelationship: customer.mebaDaakye?.guardian.relationship ?? "Mother",
    guardianGhanaCard: customer.mebaDaakye?.guardian.ghanaCardNumber ?? "",
    guardianUseChildAddress: Boolean(
      customer.mebaDaakye?.guardian.location &&
        customer.mebaDaakye.guardian.location.trim().toLowerCase() === custLoc.trim().toLowerCase()
    ),
    guardianLocation: customer.mebaDaakye?.guardian.location ?? "",
    guardianHouseNumber: customer.mebaDaakye?.guardian.houseNumber ?? "",
    useControllerPhone: Boolean(
      customer.accountType === "meba_daakye" &&
        customer.mebaDaakye?.guardian.phone &&
        mebaControllerPhoneKey(customer.phone) &&
        mebaControllerPhoneKey(customer.phone) ===
          mebaControllerPhoneKey(customer.mebaDaakye.guardian.phone)
    )
  };
}

async function preparePhoto(dataUrl: string | undefined): Promise<string | undefined> {
  if (!dataUrl) {
    return undefined;
  }
  const compressed = await compressImageDataUrl(dataUrl);
  if (!isDataUrlWithinLimit(compressed)) {
    throw new Error("PHOTO_TOO_LARGE");
  }
  return compressed;
}

function initialsFor(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function RegistrationPreview({
  form,
  isOffice,
  branchLabel,
  agentLabel,
  photoUrl,
  idCardPhotoUrl,
  openingFee,
  accountLabel,
  fields
}: {
  form: typeof EMPTY_FORM;
  isOffice: boolean;
  branchLabel: string;
  agentLabel: string;
  photoUrl?: string;
  idCardPhotoUrl?: string;
  openingFee: number;
  accountLabel: string;
  fields: RegistrationFormSetup["fields"];
}) {
  const customerAddress =
    [form.location, fields.houseNumber === "hidden" ? "" : form.houseNumber].filter(Boolean).join(", ") || "—";
  const kinAddress =
    (form.kinUseCustomerAddress
      ? [form.location, form.houseNumber].filter(Boolean).join(", ")
      : [form.kinLocation, form.kinHouseNumber].filter(Boolean).join(", ")) || "—";
  const usesOpeningCharge = form.accountType === "savings" || form.accountType === "meba_daakye";
  const showDailyContribution = showDailyContributionForAccountType(
    form.accountType,
    fields.dailyContribution
  );
  const dailyContribution = showDailyContribution
    ? parseDailyContribution(form.dailyContributionAmount)
    : 0;
  const isSimplifiedKyc = form.idCardType === "no_id_simplified_kyc";
  const showIdPhoto = !isSimplifiedKyc && fields.idCardPhoto !== "hidden" && Boolean(idCardPhotoUrl);
  const showCustomerPhoto = (isSimplifiedKyc || fields.customerPhoto !== "hidden") && Boolean(photoUrl);
  const showPhotosSection = showIdPhoto || showCustomerPhoto;
  const previewPhone =
    form.accountType === "meba_daakye" && form.useControllerPhone
      ? form.guardianPhone
      : form.phone;

  return (
    <div className="agent-reg-preview">
      <div className="agent-reg-preview__hero">
        <div className="agent-reg-preview__avatar" aria-hidden="true">
          {showCustomerPhoto && photoUrl ? (
            <img src={photoUrl} alt="" />
          ) : (
            <span>{initialsFor(form.fullName)}</span>
          )}
        </div>
        <div className="agent-reg-preview__hero-body">
          <div className="agent-reg-preview__hero-top">
            <h3 className="agent-reg-preview__name">{form.fullName || "New customer"}</h3>
            <span className="agent-reg-preview__pill">{accountLabel}</span>
          </div>
          <div className="agent-reg-preview__hero-meta">
            <span>{previewPhone || "—"}</span>
            {customerAddress !== "—" ? (
              <>
                <span className="agent-reg-preview__sep" aria-hidden="true">·</span>
                <span>{customerAddress}</span>
              </>
            ) : null}
          </div>
          <div className="agent-reg-preview__hero-chips">
            {showDailyContribution ? (
              <span className="agent-reg-preview__chip agent-reg-preview__chip--accent">
                Daily: GHS {formatAccountAmount(dailyContribution)}
              </span>
            ) : null}
            {usesOpeningCharge ? (
              <span className="agent-reg-preview__chip agent-reg-preview__chip--accent">
                Initial deposit: {money(parseDailyContribution(form.initialDepositAmount))}
              </span>
            ) : null}
            {isOffice && branchLabel ? (
              <span className="agent-reg-preview__chip">{branchLabel}</span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="agent-reg-preview__sections">
        {isOffice ? (
          <section className="agent-reg-preview__card">
            <h4 className="agent-reg-preview__card-title">Branch &amp; servicing</h4>
            <dl className="agent-reg-preview__grid">
              <div>
                <dt>Home branch</dt>
                <dd>{branchLabel || "—"}</dd>
              </div>
              <div>
                <dt>Assigned field agent</dt>
                <dd>{agentLabel || "—"}</dd>
              </div>
            </dl>
          </section>
        ) : null}

        <section className="agent-reg-preview__card">
          <h4 className="agent-reg-preview__card-title">Personal &amp; contact</h4>
          <dl className="agent-reg-preview__grid">
            <div>
              <dt>Full name</dt>
              <dd>{form.fullName || "—"}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd>
                {previewPhone || "—"}
                {form.accountType === "meba_daakye" && form.useControllerPhone
                  ? " (controller)"
                  : ""}
              </dd>
            </div>
            {fields.email !== "hidden" && form.email ? (
              <div>
                <dt>Email</dt>
                <dd>{form.email}</dd>
              </div>
            ) : null}
            {fields.dateOfBirth !== "hidden" ? (
              <div>
                <dt>Date of birth</dt>
                <dd>{form.dateOfBirth || "—"}</dd>
              </div>
            ) : null}
            {fields.occupation !== "hidden" ? (
              <div>
                <dt>Occupation</dt>
                <dd>{form.occupation || "—"}</dd>
              </div>
            ) : null}
            <div className="agent-reg-preview__span-2">
              <dt>Address</dt>
              <dd>{customerAddress}</dd>
            </div>
          </dl>
        </section>

        <section className="agent-reg-preview__card">
          <h4 className="agent-reg-preview__card-title">Account &amp; identity</h4>
          <dl className="agent-reg-preview__grid">
            <div>
              <dt>Account type</dt>
              <dd>{accountLabel}</dd>
            </div>
            {showDailyContribution ? (
              <div>
                <dt>
                  {form.accountType === "meba_daakye"
                    ? `${MEBA_CONTRIBUTION_CADENCE_LABELS[form.mebaCadence]} contribution`
                    : "Daily contribution"}
                </dt>
                <dd>
                  {dailyContribution > 0 ? `GHS ${formatAccountAmount(dailyContribution)}` : "Flexible"}
                </dd>
              </div>
            ) : null}
            {fields.idCardNumber !== "hidden" ? (
              isSimplifiedKyc ? (
                <>
                  <div>
                    <dt>KYC tier</dt>
                    <dd>
                      <span className="kyc-tier-badge kyc-tier-badge--simplified">
                        Tier 1 · Simplified KYC
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Nationality</dt>
                    <dd>{form.nationality || "—"}</dd>
                  </div>
                  <div>
                    <dt>Local introducer</dt>
                    <dd>
                      {form.introducerName || "—"} ({form.introducerRelationship || "—"})
                    </dd>
                  </div>
                  <div>
                    <dt>Introducer Ghana Card &amp; phone</dt>
                    <dd className="agent-reg-preview__mono">
                      {form.introducerGhanaCard || "—"} · {form.introducerPhone || "—"}
                    </dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>ID card type</dt>
                    <dd>{formatIdCardTypeLabel(form.idCardType)}</dd>
                  </div>
                  <div>
                    <dt>ID card number</dt>
                    <dd className="agent-reg-preview__mono">{form.idCardNumber || "—"}</dd>
                  </div>
                </>
              )
            ) : null}
            {usesOpeningCharge ? (
              <div className="agent-reg-preview__span-2">
                <dt>Initial deposit</dt>
                <dd>
                  {money(parseDailyContribution(form.initialDepositAmount))} — credits to account on
                  approval
                  {openingFee > 0 ? ` (minimum locked balance: ${money(openingFee)})` : ""}
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        {form.accountType === "meba_daakye" ? (
          <section className="agent-reg-preview__card">
            <h4 className="agent-reg-preview__card-title">Controller (not the owner)</h4>
            <p className="muted">{MEBA_CONTROLLER_NOTICE}</p>
            <dl className="agent-reg-preview__grid">
              <div>
                <dt>Name</dt>
                <dd>{form.guardianName || "—"}</dd>
              </div>
              <div>
                <dt>Relationship</dt>
                <dd>{form.guardianRelationship || "—"}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{form.guardianPhone || "—"}</dd>
              </div>
              <div>
                <dt>Ghana Card</dt>
                <dd className="agent-reg-preview__mono">{form.guardianGhanaCard || "—"}</dd>
              </div>
            </dl>
          </section>
        ) : fields.nextOfKin !== "hidden" ? (
          <section className="agent-reg-preview__card">
            <h4 className="agent-reg-preview__card-title">Next of kin</h4>
            <dl className="agent-reg-preview__grid">
              <div>
                <dt>Name</dt>
                <dd>{form.kinName || "—"}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{form.kinPhone || "—"}</dd>
              </div>
              <div className="agent-reg-preview__span-2">
                <dt>Address</dt>
                <dd>{kinAddress}</dd>
              </div>
            </dl>
          </section>
        ) : null}
      </div>

      {showPhotosSection ? (
        <section className="agent-reg-preview__card">
          <h4 className="agent-reg-preview__card-title">Uploaded photos</h4>
          <div className="agent-reg-preview__photos">
            {showCustomerPhoto && photoUrl ? (
              <figure className="agent-reg-preview__photo-card">
                <div className="agent-reg-preview__photo-frame agent-reg-preview__photo-frame--portrait">
                  <img src={photoUrl} alt="Customer photo preview" />
                </div>
                <figcaption>Customer photo</figcaption>
              </figure>
            ) : null}
            {showIdPhoto && idCardPhotoUrl ? (
              <figure className="agent-reg-preview__photo-card">
                <div className="agent-reg-preview__photo-frame agent-reg-preview__photo-frame--id">
                  <img src={idCardPhotoUrl} alt="ID card preview" />
                </div>
                <figcaption>ID card</figcaption>
              </figure>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function FieldHint({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <p className="field-hint muted" id={id}>
      {children}
    </p>
  );
}

export function RegistrationModal({
  open,
  onClose,
  onSubmitted,
  variant = "agent",
  defaultBranchId,
  branches: branchesProp = [],
  editCustomer = null
}: Props) {
  const { showToast } = useToast();
  const isOffice = variant === "office";
  const isEditMode = Boolean(editCustomer);
  const [submitting, setSubmitting] = useState(false);
  const [loadingExisting, setLoadingExisting] = useState(false);
  const [step, setStep] = useState<"form" | "preview">("form");
  const [form, setForm] = useState(EMPTY_FORM);
  const [customNationalityMode, setCustomNationalityMode] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string | undefined>();
  const [photoName, setPhotoName] = useState<string | undefined>();
  const [idCardPhotoUrl, setIdCardPhotoUrl] = useState<string | undefined>();
  const [idCardPhotoName, setIdCardPhotoName] = useState<string | undefined>();
  const [formSetup, setFormSetup] = useState<RegistrationFormSetup>(() => defaultRegistrationFormSetup());
  const appliedDailyKey = useRef("");
  const [homeBranchId, setHomeBranchId] = useState("");
  const [assignedFieldAgentId, setAssignedFieldAgentId] = useState("");
  const [agents, setAgents] = useState<FieldAgentOption[]>([]);
  const [recentDuplicates, setRecentDuplicates] = useState<RecentDuplicateCustomerMatch[]>([]);
  const [controllerMatch, setControllerMatch] = useState<Customer | null>(null);

  const activeBranches = useMemo(
    () => branchesProp.filter((b) => b.status !== "inactive"),
    [branchesProp]
  );

  const agentsForBranch = useMemo(() => {
    if (!homeBranchId) {
      return agents.filter((a) => a.status === "active");
    }
    const matching = agents.filter(
      (a) => a.status === "active" && (!a.branchId || a.branchId === homeBranchId)
    );
    return matching.length > 0 ? matching : agents.filter((a) => a.status === "active");
  }, [agents, homeBranchId]);

  const isSavings = form.accountType === "savings";
  const isMeba = form.accountType === "meba_daakye";
  const usesOpeningCharge = isSavings || isMeba;
  const showDailyContribution = showDailyContributionForAccountType(
    form.accountType,
    formSetup.fields.dailyContribution
  );
  const openingFee = formSetup.savingsOpeningFeeGhs;
  const activeForm = formSetup.forms.find((item) => item.id === form.accountType);
  const offeredForms = formSetup.forms.filter((item) => item.enabled);
  const accountHint = usesOpeningCharge
    ? `Minimum initial deposit ${money(openingFee)}. ${activeForm?.hint ?? ""}`.trim()
    : activeForm?.hint;

  useEffect(() => {
    if (!open || !isOffice) {
      return;
    }
    void listFieldAgents()
      .then((rows) => setAgents(rows))
      .catch(() => setAgents([]));
  }, [open, isOffice]);

  useEffect(() => {
    if (!open || !isOffice) {
      return;
    }
    setHomeBranchId((current) => {
      if (current && activeBranches.some((branch) => branch.id === current)) {
        return current;
      }
      return defaultBranchId ?? activeBranches[0]?.id ?? "";
    });
  }, [open, isOffice, defaultBranchId, activeBranches]);

  useEffect(() => {
    if (!isOffice || !homeBranchId) {
      return;
    }
    if (assignedFieldAgentId && agentsForBranch.some((a) => a.userId === assignedFieldAgentId)) {
      return;
    }
    setAssignedFieldAgentId(agentsForBranch[0]?.userId ?? "");
  }, [isOffice, homeBranchId, agentsForBranch, assignedFieldAgentId]);

  useEffect(() => {
    if (!open) {
      setStep("form");
      setForm(EMPTY_FORM);
      setCustomNationalityMode(false);
      setPhotoUrl(undefined);
      setPhotoName(undefined);
      setIdCardPhotoUrl(undefined);
      setIdCardPhotoName(undefined);
      setHomeBranchId("");
      setAssignedFieldAgentId("");
      setLoadingExisting(false);
      setControllerMatch(null);
      return;
    }
    if (!editCustomer) {
      return;
    }
    const applyCustomer = (c: Customer) => {
      setForm(formStateFromCustomer(c));
      const nat = (c.nationality ?? "").trim();
      setCustomNationalityMode(Boolean(nat) && !NATIONALITY_OPTION_SET.has(nat));
      if (c.photoUrl) {
        setPhotoUrl(c.photoUrl);
        setPhotoName("Saved customer photo");
      }
      if (c.idCardPhotoUrl) {
        setIdCardPhotoUrl(c.idCardPhotoUrl);
        setIdCardPhotoName("Saved ID photo");
      }
      if (c.homeBranchId) {
        setHomeBranchId(c.homeBranchId);
      }
      if (c.assignedFieldAgentId) {
        setAssignedFieldAgentId(c.assignedFieldAgentId);
      }
    };
    applyCustomer(editCustomer);
    let cancelled = false;
    setLoadingExisting(true);
    void getCustomer(editCustomer.id)
      .then((full) => {
        if (!cancelled) {
          applyCustomer(full);
        }
      })
      .catch(() => {
        /* keep fields from list record */
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingExisting(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, editCustomer]);

  useEffect(() => {
    if (!formSetup.simplifiedKyc.enabled && form.idCardType === "no_id_simplified_kyc") {
      setForm((prev) => ({
        ...prev,
        idCardType: "ghana_card",
        introducerName: "",
        introducerPhone: "",
        introducerRelationship: "",
        introducerGhanaCard: ""
      }));
    }
  }, [formSetup.simplifiedKyc.enabled, form.idCardType]);

  useEffect(() => {
    if (!open) {
      appliedDailyKey.current = "";
      return;
    }
    if (isEditMode) {
      return;
    }
    const selected = formSetup.forms.find((item) => item.id === form.accountType);
    const active = selected?.enabled ? selected : formSetup.forms.find((item) => item.enabled);
    if (!active) {
      return;
    }
    const key = `${active.id}:${active.defaultDailyContributionGhs}:${formSetup.fields.dailyContribution}:${formSetup.savingsOpeningFeeGhs}`;
    if (appliedDailyKey.current === key) {
      return;
    }
    appliedDailyKey.current = key;
    const showDaily = showDailyContributionForAccountType(
      active.id,
      formSetup.fields.dailyContribution
    );
    const daily = showDaily ? active.defaultDailyContributionGhs.toFixed(2) : "0";
    const defaultInitDeposit = formSetup.savingsOpeningFeeGhs.toFixed(2);
    setForm((prev) => ({
      ...prev,
      accountType: active.id,
      dailyContributionAmount: daily,
      mebaCadence:
        active.id === "meba_daakye"
          ? (formSetup.mebaDaakye?.defaultCadence ?? prev.mebaCadence)
          : prev.mebaCadence,
      initialDepositAmount:
        active.id === "savings" || active.id === "meba_daakye"
          ? prev.initialDepositAmount && parseDailyContribution(prev.initialDepositAmount) >= formSetup.savingsOpeningFeeGhs
            ? prev.initialDepositAmount
            : defaultInitDeposit
          : prev.initialDepositAmount
    }));
  }, [open, form.accountType, formSetup]);

  useEffect(() => {
    if (!open || !isMeba) {
      return;
    }
    const phone = form.guardianPhone.trim();
    const card = form.guardianGhanaCard.trim();
    if (!mebaControllerPhoneKey(phone) && !mebaControllerCardKey(card)) {
      setControllerMatch(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void lookupMebaController({ phone, ghanaCardNumber: card })
        .then((match) => {
          if (cancelled) {
            return;
          }
          setControllerMatch(match);
          if (match) {
            setForm((prev) => ({
              ...prev,
              guardianName: prev.guardianName.trim() || match.fullName,
              guardianPhone: prev.guardianPhone.trim() || match.phone,
              guardianGhanaCard: prev.guardianGhanaCard.trim() || match.idCardNumber || prev.guardianGhanaCard,
              guardianLocation: prev.guardianLocation.trim() || match.location || prev.guardianLocation,
              guardianHouseNumber: prev.guardianHouseNumber.trim() || match.houseNumber || prev.guardianHouseNumber
            }));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setControllerMatch(null);
          }
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, isMeba, form.guardianPhone, form.guardianGhanaCard]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void getRegistrationFormSetup()
      .then((setup) => {
        if (!cancelled) {
          setFormSetup(setup);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFormSetup(defaultRegistrationFormSetup());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  function updateField<K extends keyof typeof EMPTY_FORM>(key: K, value: (typeof EMPTY_FORM)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function draftRegistration() {
    const askKin = formSetup.fields.nextOfKin !== "hidden";
    const kinStarted = Boolean(
      form.kinName.trim() ||
        form.kinPhone.trim() ||
        form.kinLocation.trim() ||
        form.kinHouseNumber.trim()
    );
    const includeKin = askKin && (formSetup.fields.nextOfKin === "required" || kinStarted);
    return {
      accountType: form.accountType,
      email: form.email,
      houseNumber: form.houseNumber,
      dateOfBirth: form.dateOfBirth,
      occupation: form.occupation,
      idCardType: form.idCardType,
      idCardNumber: form.idCardNumber,
      nationality: form.nationality,
      kycIntroducer:
        form.idCardType === "no_id_simplified_kyc"
          ? {
              fullName: form.introducerName,
              phone: form.introducerPhone,
              relationship: form.introducerRelationship,
              ghanaCardNumber: form.introducerGhanaCard
            }
          : undefined,
      idCardPhotoUrl,
      photoUrl,
      nextOfKin: includeKin
        ? {
            fullName: form.kinName,
            phone: form.kinPhone,
            location: form.kinUseCustomerAddress ? form.location : form.kinLocation,
            houseNumber: form.kinUseCustomerAddress
              ? form.houseNumber || undefined
              : form.kinHouseNumber || undefined
          }
        : undefined,
      dailyContributionAmount: showDailyContribution
        ? parseDailyContribution(form.dailyContributionAmount)
        : 0,
      mebaDaakye: isMeba
        ? {
            contributionCadence: form.mebaCadence,
            targetAmount: form.mebaTargetAmount.trim()
              ? parseDailyContribution(form.mebaTargetAmount)
              : null,
            maturityDate: form.mebaMaturityDate.trim() || null,
            guardian: {
              fullName: form.guardianName,
              phone: form.guardianPhone,
              relationship: form.guardianRelationship,
              ghanaCardNumber: form.guardianGhanaCard,
              location: form.guardianUseChildAddress ? form.location : form.guardianLocation,
              houseNumber: form.guardianUseChildAddress
                ? form.houseNumber || undefined
                : form.guardianHouseNumber || undefined,
              controllerCustomerId: controllerMatch?.id ?? null
            }
          }
        : undefined
    };
  }

  const accountPhone =
    isMeba && form.useControllerPhone ? form.guardianPhone.trim() : form.phone.trim();
  const phoneDigitsCount = accountPhone.replace(/\D/g, "").length;
  const phoneIssue = accountPhone ? validateCustomerPhoneNumber(accountPhone) : null;

  function reviewError(): string | null {
    if (!form.fullName.trim() || !form.location.trim()) {
      return "Fill in the customer's name and location.";
    }
    if (isMeba && form.useControllerPhone) {
      if (!form.guardianPhone.trim()) {
        return "Enter the controller's phone number, or uncheck use controller phone and enter the child's number.";
      }
    } else if (!form.phone.trim()) {
      return "Fill in the customer's name, phone, and location.";
    }
    const phoneErr = validateCustomerPhoneNumber(accountPhone);
    if (phoneErr) {
      return phoneErr;
    }
    const issue = registrationFormIssue(draftRegistration(), formSetup);
    if (issue) {
      return issue;
    }
    if (usesOpeningCharge) {
      const initDepText = form.initialDepositAmount.trim();
      const initDep = parseDailyContribution(initDepText);
      if (!initDepText || !Number.isFinite(Number(initDepText))) {
        return `Enter an initial deposit of at least ${money(openingFee)}.`;
      }
      if (initDep < openingFee) {
        return `Initial deposit must be at least ${money(openingFee)} (minimum locked balance).`;
      }
    }
    if (isOffice) {
      if (activeBranches.length === 0) {
        return "Add an active branch before registering customers.";
      }
      if (!homeBranchId || !assignedFieldAgentId) {
        return "Select home branch and assigned field agent.";
      }
      if (agentsForBranch.length === 0) {
        return "Add an active field agent for this branch first.";
      }
    }
    return null;
  }

  function handleReview(event: FormEvent) {
    event.preventDefault();
    const error = reviewError();
    if (error) {
      showToast(error, "error");
      return;
    }
    setStep("preview");
  }

  async function handleSubmit(allowDuplicateConfirm = false) {
    const error = reviewError();
    if (error) {
      showToast(error, "error");
      setStep("form");
      return;
    }

    setSubmitting(true);
    try {
      const photoForSubmit = await preparePhoto(photoUrl);
      const idCardForSubmit = await preparePhoto(idCardPhotoUrl);
      const cleaned = registrationPayloadForSetup(
        {
          ...draftRegistration(),
          idCardPhotoUrl: idCardForSubmit,
          photoUrl: photoForSubmit
        },
        formSetup
      );
      const submitIssue = registrationFormIssue(cleaned, formSetup);
      if (submitIssue) {
        showToast(submitIssue, "error");
        setSubmitting(false);
        setStep("form");
        return;
      }

      const payload: CustomerRegistrationInput = {
        fullName: form.fullName,
        email: cleaned.email,
        phone: accountPhone,
        location: form.location,
        houseNumber: cleaned.houseNumber,
        dateOfBirth: cleaned.dateOfBirth,
        occupation: cleaned.occupation,
        accountType: form.accountType,
        idCardType: cleaned.idCardType as CustomerIdCardType | undefined,
        idCardNumber: cleaned.idCardNumber,
        nationality: cleaned.nationality,
        kycIntroducer:
          cleaned.kycIntroducer?.fullName &&
          cleaned.kycIntroducer.phone &&
          cleaned.kycIntroducer.relationship &&
          cleaned.kycIntroducer.ghanaCardNumber
            ? {
                fullName: cleaned.kycIntroducer.fullName,
                phone: cleaned.kycIntroducer.phone,
                relationship: cleaned.kycIntroducer.relationship,
                ghanaCardNumber: cleaned.kycIntroducer.ghanaCardNumber
              }
            : undefined,
        photoUrl: cleaned.photoUrl,
        idCardPhotoUrl: cleaned.idCardPhotoUrl,
        savingsOpeningFeeCollected: usesOpeningCharge ? true : undefined,
        initialDepositAmount: usesOpeningCharge
          ? parseDailyContribution(form.initialDepositAmount)
          : undefined,
        nextOfKin: cleaned.nextOfKin?.fullName && cleaned.nextOfKin.phone && cleaned.nextOfKin.location
          ? {
              fullName: cleaned.nextOfKin.fullName,
              phone: cleaned.nextOfKin.phone,
              location: cleaned.nextOfKin.location,
              houseNumber: cleaned.nextOfKin.houseNumber
            }
          : undefined,
        dailyContributionAmount: cleaned.dailyContributionAmount ?? 0,
        mebaDaakye: isMeba ? cleaned.mebaDaakye : undefined,
        ...(allowDuplicateConfirm ? { allowDuplicateConfirm: true } : {}),
        ...(isOffice
          ? { homeBranchId, assignedFieldAgentId }
          : {})
      };
      if (isEditMode && editCustomer) {
        const customer = await resubmitCustomerRegistration(editCustomer.id, payload);
        setRecentDuplicates([]);
        showToast("Registration corrected and resubmitted for coordinator approval", "success");
        onSubmitted(customer);
        onClose();
      } else if (isOffice) {
        const customer = await submitCustomerRegistration(payload);
        setRecentDuplicates([]);
        showToast("Registration submitted for coordinator approval", "success");
        onSubmitted(customer);
        onClose();
      } else {
        const result = await submitRegistrationOnlineOrQueue(payload);
        setRecentDuplicates([]);
        if (result.mode === "offline") {
          showToast("Saved offline. Will sync when online.", "info");
        } else {
          showToast("Registration submitted for approval", "success");
        }
        onSubmitted(result.customer);
        onClose();
      }
    } catch (error) {
      if (isRecentDuplicateCustomerError(error)) {
        setRecentDuplicates(error.matches);
        showToast(error.message, "error");
      } else if (error instanceof Error && error.message === "PHOTO_TOO_LARGE") {
        showToast("Photo is too large after compression. Try another image.", "error");
      } else {
        showToast(toUserFacingError(error, "Failed to submit registration"), "error");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const officeReady = activeBranches.length > 0 && agentsForBranch.length > 0;
  const parsedInitialDeposit =
    form.initialDepositAmount.trim() === "" ? NaN : Number(form.initialDepositAmount);
  const initialDepositBelowMin =
    usesOpeningCharge && (!Number.isFinite(parsedInitialDeposit) || parsedInitialDeposit < openingFee);
  const previewBranch = activeBranches.find((branch) => branch.id === homeBranchId);
  const previewAgent = agentsForBranch.find((agent) => agent.userId === assignedFieldAgentId);

  return (
    <>
    <Modal
      open={open}
      title={
        isEditMode
          ? "Fix & resubmit registration"
          : isOffice
            ? "Register walk-in customer"
            : "Create new account"
      }
      subtitle={
        isEditMode
          ? "Correct the details requested by the coordinator and resubmit for approval."
          : isOffice
            ? "Full registration at the branch — same as field agent onboarding. Account number after approval."
            : "Account number is assigned after coordinator approval."
      }
      onClose={onClose}
      panelClassName="modal-panel--70 modal-panel--registration"
      captureDismiss={step !== "preview"}
      footer={
        <>
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="agent-registration-form"
            className="button"
            disabled={
              submitting ||
              loadingExisting ||
              (isOffice && !officeReady) ||
              initialDepositBelowMin
            }
          >
            {loadingExisting ? "Loading saved details…" : "Review details"}
          </button>
        </>
      }
    >
      <form
        id="agent-registration-form"
        className="stack-form agent-form"
        onSubmit={handleReview}
        autoComplete="off"
      >
        {isEditMode && editCustomer ? (
          <div
            className="callover-danger-form"
            role="status"
            style={{ marginBottom: "0.75rem" }}
          >
            <p className="callover-danger-form__note">
              <strong>Returned by coordinator — action required:</strong>{" "}
              {editCustomer.rejectionReason?.trim() ||
                "Please review and correct the customer details, then resubmit for approval."}
            </p>
            {loadingExisting ? (
              <p className="muted" style={{ margin: 0, fontSize: "0.8rem" }}>
                Loading saved photos and KYC details…
              </p>
            ) : null}
          </div>
        ) : null}
        <section className="agent-form__section">
          <h3 className="agent-form__section-title">Branch &amp; servicing</h3>
          {isOffice && activeBranches.length === 0 ? (
            <p className="muted agent-form__section-note">No active branches. Add one under Settings → Branches.</p>
          ) : null}
          <div className="agent-form__grid">
            {isOffice ? (
              <>
              <label className="field">
                <span>
                  Home branch
                  <Req />
                </span>
                <select
                  value={homeBranchId}
                  onChange={(e) => setHomeBranchId(e.target.value)}
                  required
                >
                  <option value="">Select branch</option>
                  {activeBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>
                  Assigned field agent
                  <Req />
                </span>
                <select
                  value={assignedFieldAgentId}
                  onChange={(e) => setAssignedFieldAgentId(e.target.value)}
                  required
                >
                  <option value="">Select agent</option>
                  {agentsForBranch.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.fullName?.trim() || a.email || a.userId}
                    </option>
                  ))}
                </select>
                {agentsForBranch.length === 0 ? (
                  <FieldHint>No active field agents for this branch.</FieldHint>
                ) : null}
              </label>
              </>
            ) : null}
            <label className="field agent-form__span-2">
              <span>
                Account type
                <Req />
              </span>
              <select
                value={form.accountType}
                onChange={(e) => updateField("accountType", e.target.value as AccountType)}
                aria-describedby="account-type-hint"
              >
                {(offeredForms.length > 0 ? offeredForms : formSetup.forms).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              {accountHint ? (
                <FieldHint id="account-type-hint">{accountHint}</FieldHint>
              ) : null}
            </label>
          </div>
        </section>

        <section className="agent-form__section">
          <h3 className="agent-form__section-title">Personal details</h3>
          <div className="agent-form__grid">
            <label className="field agent-form__span-2">
              <span>
                {isMeba ? "Child's full name" : "Full name"}
                <Req />
              </span>
              <input
                value={form.fullName}
                onChange={(e) => updateField("fullName", e.target.value)}
                placeholder="e.g. Kwame Mensah"
                autoComplete="name"
                required
              />
            </label>

            {formSetup.fields.email !== "hidden" ? (
            <label className="field">
              <span>
                Email
                {formSetup.fields.email === "required" ? <Req /> : " (optional)"}
              </span>
              <input
                type="email"
                value={form.email}
                onChange={(e) => updateField("email", e.target.value)}
                placeholder="e.g. kwame@email.com"
                autoComplete="email"
                required={formSetup.fields.email === "required"}
              />
            </label>
            ) : null}

            <label className="field">
              <span>
                {isMeba ? "Child's phone" : "Phone"}
                {isMeba && form.useControllerPhone ? " (optional)" : <Req />}
              </span>
              <input
                type="tel"
                inputMode="tel"
                value={isMeba && form.useControllerPhone ? form.guardianPhone : form.phone}
                onChange={(e) => updateField("phone", e.target.value)}
                placeholder="e.g. 024 123 4567"
                autoComplete="tel"
                disabled={isMeba && form.useControllerPhone}
                aria-invalid={Boolean(phoneIssue)}
                className={phoneIssue ? "field-input--invalid" : undefined}
                required={!(isMeba && form.useControllerPhone)}
              />
              {isMeba ? (
                <label className="checkbox-row" style={{ marginTop: "0.35rem" }}>
                  <input
                    type="checkbox"
                    checked={form.useControllerPhone}
                    onChange={(e) => updateField("useControllerPhone", e.target.checked)}
                  />
                  <span>Use the controller&apos;s phone — child has no phone</span>
                </label>
              ) : null}
              {phoneIssue ? (
                <small className="field-phone-hint field-phone-hint--error" role="alert">
                  {phoneIssue}
                </small>
              ) : accountPhone ? (
                <small className="field-phone-hint field-phone-hint--ok">
                  ✓ {phoneDigitsCount} digits — SMS alerts go to this number
                </small>
              ) : (
                <small className="field-phone-hint muted">
                  {isMeba
                    ? "Enter the child's number, or tick the box to use the mother/relative's phone."
                    : "Enter a 10-digit mobile number (e.g. 0241234567) for SMS notifications."}
                </small>
              )}
            </label>

            {formSetup.fields.dateOfBirth !== "hidden" ? (
              <label className="field">
                <span>
                  {isMeba ? "Child's date of birth" : "Date of birth"}
                  {isMeba || formSetup.fields.dateOfBirth === "required" ? <Req /> : " (optional)"}
                </span>
                <input
                  type="date"
                  value={form.dateOfBirth}
                  onChange={(e) => updateField("dateOfBirth", e.target.value)}
                  max={new Date().toISOString().slice(0, 10)}
                  required={isMeba || formSetup.fields.dateOfBirth === "required"}
                />
              </label>
            ) : null}

            {formSetup.fields.occupation !== "hidden" ? (
              <label className="field">
                <span>
                  Occupation
                  {formSetup.fields.occupation === "required" ? <Req /> : " (optional)"}
                </span>
                <input
                  value={form.occupation}
                  onChange={(e) => updateField("occupation", e.target.value)}
                  placeholder="e.g. Trader, Teacher"
                  required={!isMeba && formSetup.fields.occupation === "required"}
                />
              </label>
            ) : null}

            <label className="field">
              <span>
                Location / area
                <Req />
              </span>
              <input
                value={form.location}
                onChange={(e) => updateField("location", e.target.value)}
                placeholder="e.g. Osu, Accra"
                required
              />
            </label>

            {formSetup.fields.houseNumber !== "hidden" ? (
            <label className="field">
              <span>
                House number
                {formSetup.fields.houseNumber === "required" ? <Req /> : " (optional)"}
              </span>
              <input
                value={form.houseNumber}
                onChange={(e) => updateField("houseNumber", e.target.value)}
                placeholder="e.g. H/12, Block B"
                required={formSetup.fields.houseNumber === "required"}
              />
            </label>
            ) : null}
          </div>
        </section>

        {usesOpeningCharge ? (
          <section className="agent-savings-panel agent-form__span-2" aria-labelledby="savings-initial-deposit-title">
            <h3 id="savings-initial-deposit-title" className="agent-savings-panel__title">
              {isMeba ? "Meba Daakye — Initial deposit" : "Savings — Initial deposit"}
            </h3>
            <ol className="agent-savings-panel__steps muted">
              <li>
                <strong>Credited after approval</strong> — the full initial deposit is credited to
                the customer&apos;s account once approved and the account number is ready.
              </li>
              {openingFee > 0 ? (
                <li>
                  <strong>Minimum locked balance ({money(openingFee)})</strong> — initial deposit
                  must be at least {money(openingFee)}. The locked minimum is held on the account
                  according to Commission Settings (<em>When to deduct</em>).
                </li>
              ) : null}
            </ol>

            <label className="field">
              <span>
                Initial deposit (GHS){openingFee > 0 ? ` — min ${money(openingFee)}` : ""}
                <Req />
              </span>
              <input
                type="number"
                inputMode="decimal"
                min={openingFee}
                step="0.01"
                value={form.initialDepositAmount}
                aria-invalid={initialDepositBelowMin ? "true" : undefined}
                onKeyDown={(e) => {
                  if (e.key === "-" || e.key === "+" || e.key === "e" || e.key === "E") {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  if (isValidDailyContributionInput(next)) {
                    updateField("initialDepositAmount", next);
                  }
                }}
                onBlur={() => {
                  const raw = form.initialDepositAmount.trim();
                  const num = raw === "" ? NaN : Number(raw);
                  if (!Number.isFinite(num) || num < openingFee) {
                    updateField("initialDepositAmount", openingFee.toFixed(2));
                    if (raw !== "" && openingFee > 0) {
                      showToast(
                        `Initial deposit cannot be less than ${money(openingFee)} (minimum locked balance).`,
                        "error"
                      );
                    }
                  }
                }}
                placeholder={openingFee > 0 ? openingFee.toFixed(2) : "0.00"}
                required
              />
              {initialDepositBelowMin && openingFee > 0 ? (
                <p className="field-error" role="alert">
                  Cannot be less than {money(openingFee)} (minimum locked balance).
                </p>
              ) : null}
            </label>
          </section>
        ) : null}

        {formSetup.fields.idCardNumber !== "hidden" ||
        formSetup.fields.idCardPhoto !== "hidden" ||
        formSetup.fields.customerPhoto !== "hidden" ? (
        <section className="agent-form__section">
          <h3 className="agent-form__section-title">Identity &amp; KYC</h3>
          {formSetup.fields.idCardNumber !== "hidden" ? (
          <div className="agent-form__grid">
            <label
              className={`field${form.idCardType === "no_id_simplified_kyc" ? " agent-form__span-2" : ""}`}
            >
              <span>ID card type</span>
              <select
                value={form.idCardType}
                onChange={(e) => {
                  const nextType = e.target.value as CustomerIdCardType;
                  updateField("idCardType", nextType);
                  if (nextType === "ghana_card" && form.idCardNumber) {
                    updateField("idCardNumber", formatGhanaCardInput(form.idCardNumber));
                  }
                }}
              >
                {CUSTOMER_ID_CARD_TYPE_OPTIONS.filter(
                  (opt) => !opt.isSimplifiedKyc || formSetup.simplifiedKyc.enabled
                ).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {form.idCardType !== "no_id_simplified_kyc" ? (
              <label className="field">
                <span>
                  {formatIdCardTypeLabel(form.idCardType)} number
                  {formSetup.fields.idCardNumber === "required" ? <Req /> : " (optional)"}
                </span>
                <input
                  value={form.idCardNumber}
                  inputMode={form.idCardType === "ghana_card" ? "numeric" : undefined}
                  onChange={(e) =>
                    updateField(
                      "idCardNumber",
                      form.idCardType === "ghana_card"
                        ? formatGhanaCardInput(e.target.value)
                        : e.target.value
                    )
                  }
                  placeholder={
                    CUSTOMER_ID_CARD_TYPE_OPTIONS.find((o) => o.value === form.idCardType)
                      ?.placeholder ?? "Enter ID number"
                  }
                  required={formSetup.fields.idCardNumber === "required"}
                />
              </label>
            ) : null}
          </div>
          ) : null}

          {form.idCardType === "no_id_simplified_kyc" ? (
            <div className="kyc-simplified-banner">
              <div className="kyc-simplified-banner__head">
                <strong>Tier 1 · Simplified KYC (BoG Susu compliance)</strong>
                <span className="kyc-tier-badge kyc-tier-badge--simplified">Simplified KYC</span>
              </div>
              <p className="muted">
                For foreign residents or customers without a national ID. Capture a clear customer
                face photo and a verified local introducer holding a valid Ghana Card.
                {formSetup.simplifiedKyc.maxBalanceGhs > 0
                  ? ` Maximum balance cap: GHS ${formatAccountAmount(formSetup.simplifiedKyc.maxBalanceGhs)}.`
                  : ""}{" "}
                Loans and investments stay locked until upgraded to Full KYC.
              </p>
              <div className="agent-form__grid">
                <label className="field">
                  <span>
                    Nationality / country of origin
                    <Req />
                  </span>
                  <select
                    value={
                      customNationalityMode
                        ? "__other__"
                        : NATIONALITY_OPTION_SET.has(form.nationality)
                          ? form.nationality
                          : ""
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "__other__") {
                        setCustomNationalityMode(true);
                        updateField("nationality", "");
                      } else {
                        setCustomNationalityMode(false);
                        updateField("nationality", val);
                      }
                    }}
                    required={!customNationalityMode}
                  >
                    <option value="">Select nationality…</option>
                    <optgroup label="West Africa (ECOWAS & neighbours)">
                      {NATIONALITY_OPTIONS.slice(0, 17).map((nat) => (
                        <option key={nat} value={nat}>
                          {nat}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Other countries">
                      {NATIONALITY_OPTIONS.slice(17).map((nat) => (
                        <option key={nat} value={nat}>
                          {nat}
                        </option>
                      ))}
                    </optgroup>
                    <option value="__other__">Other (specify)…</option>
                  </select>
                </label>
                {customNationalityMode ? (
                  <label className="field">
                    <span>
                      Specify nationality
                      <Req />
                    </span>
                    <input
                      value={form.nationality}
                      onChange={(e) => updateField("nationality", e.target.value)}
                      placeholder="Enter nationality"
                      required
                    />
                  </label>
                ) : null}
                <label className="field">
                  <span>
                    Local introducer full name
                    <Req />
                  </span>
                  <input
                    value={form.introducerName}
                    onChange={(e) => updateField("introducerName", e.target.value)}
                    placeholder="e.g. Kwame Boateng"
                    required
                  />
                </label>
                <label className="field">
                  <span>
                    Introducer phone number
                    <Req />
                  </span>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={form.introducerPhone}
                    onChange={(e) => updateField("introducerPhone", e.target.value)}
                    placeholder="e.g. 0241234567"
                    required
                  />
                </label>
                <label className="field">
                  <span>
                    Relationship to customer
                    <Req />
                  </span>
                  <input
                    value={form.introducerRelationship}
                    onChange={(e) => updateField("introducerRelationship", e.target.value)}
                    placeholder="e.g. Landlord, Employer, Market Leader"
                    required
                  />
                </label>
                <label className="field agent-form__span-2">
                  <span>
                    Introducer Ghana Card number
                    <Req />
                  </span>
                  <input
                    value={form.introducerGhanaCard}
                    inputMode="numeric"
                    onChange={(e) =>
                      updateField("introducerGhanaCard", formatGhanaCardInput(e.target.value))
                    }
                    placeholder="e.g. GHA-123456789-0"
                    required
                  />
                </label>
              </div>
            </div>
          ) : null}

          {form.idCardType !== "no_id_simplified_kyc" &&
          formSetup.fields.idCardPhoto !== "hidden" &&
          formSetup.fields.customerPhoto !== "hidden" ? (
            <div className="agent-photos-guide">
              <div className="agent-photos-guide__copy">
                <strong>Required photos — check each slot carefully</strong>
                <span className="muted">
                  Put the <b>Ghana Card / ID card</b> in Box 1 and the{" "}
                  <b>customer&apos;s face photo</b> in Box 2.
                </span>
              </div>
              {idCardPhotoUrl || photoUrl ? (
                <button
                  type="button"
                  className="button secondary button--sm agent-photos-swap-btn"
                  title="Swap ID card photo and customer face photo if placed in the wrong box"
                  onClick={() => {
                    const prevIdUrl = idCardPhotoUrl;
                    const prevIdName = idCardPhotoName;
                    setIdCardPhotoUrl(photoUrl);
                    setIdCardPhotoName(photoName);
                    setPhotoUrl(prevIdUrl);
                    setPhotoName(prevIdName);
                    showToast("Swapped ID card photo and customer face photo", "info");
                  }}
                >
                  ⇄ Swap photos
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="agent-form__photos">
            {form.idCardType !== "no_id_simplified_kyc" && formSetup.fields.idCardPhoto !== "hidden" ? (
            <AgentPhotoField
              kind="id_card"
              stepLabel="1 · ID Document"
              label="ID card photo"
              hint="Capture the front of the Ghana Card or other ID — must be readable."
              captureGuide="Center the ID card in the frame"
              facingMode="environment"
              photoUrl={idCardPhotoUrl}
              photoName={idCardPhotoName}
              onPhotoChange={(url, name) => {
                setIdCardPhotoUrl(url);
                setIdCardPhotoName(name);
              }}
              required={formSetup.fields.idCardPhoto === "required"}
            />
            ) : null}

            {form.idCardType === "no_id_simplified_kyc" || formSetup.fields.customerPhoto !== "hidden" ? (
            <AgentPhotoField
              kind="portrait"
              stepLabel={
                form.idCardType === "no_id_simplified_kyc"
                  ? "Customer Face"
                  : "2 · Customer Face"
              }
              label={
                form.idCardType === "no_id_simplified_kyc"
                  ? "Customer face photo (required for Simplified KYC)"
                  : "Customer face photo"
              }
              hint={
                form.idCardType === "no_id_simplified_kyc"
                  ? "Required for face verification on withdrawals."
                  : "Clear face / passport photo of the customer for the account file."
              }
              captureGuide="Center the customer's face in the frame"
              facingMode="user"
              photoUrl={photoUrl}
              photoName={photoName}
              onPhotoChange={(url, name) => {
                setPhotoUrl(url);
                setPhotoName(name);
              }}
              required={
                form.idCardType === "no_id_simplified_kyc" ||
                formSetup.fields.customerPhoto === "required"
              }
            />
            ) : null}
          </div>
        </section>
        ) : null}

        {isMeba ? (
        <fieldset className="agent-fieldset agent-form__section">
          <legend>
            Controller (mother or relative)
            <Req />
          </legend>
          <p className="muted">{MEBA_CONTROLLER_NOTICE}</p>
          {controllerMatch ? (
            <p className="field-phone-hint field-phone-hint--ok" role="status">
              Linked to existing account {controllerMatch.fullName}
              {controllerMatch.accountNumber ? ` · ${controllerMatch.accountNumber}` : ""}
            </p>
          ) : (
            <p className="muted">
              Enter the controller&apos;s phone or Ghana Card. If they already bank here, their
              account is linked automatically. They remain a controller only — this balance belongs
              to the child.
            </p>
          )}
          <div className="agent-form__grid">
            <label className="field">
              <span>
                Controller full name
                <Req />
              </span>
              <input
                value={form.guardianName}
                onChange={(e) => updateField("guardianName", e.target.value)}
                placeholder="e.g. Ama Mensah"
                required
              />
            </label>
            <label className="field">
              <span>
                Relationship to the child
                <Req />
              </span>
              <input
                value={form.guardianRelationship}
                onChange={(e) => updateField("guardianRelationship", e.target.value)}
                placeholder="Mother, father, aunt…"
                required
              />
            </label>
            <label className="field">
              <span>
                Controller phone
                <Req />
              </span>
              <input
                type="tel"
                inputMode="tel"
                value={form.guardianPhone}
                onChange={(e) => updateField("guardianPhone", e.target.value)}
                placeholder="e.g. 024 123 4567"
                required
              />
            </label>
            <label className="field">
              <span>
                Controller Ghana Card
                <Req />
              </span>
              <input
                value={form.guardianGhanaCard}
                onChange={(e) =>
                  updateField("guardianGhanaCard", formatGhanaCardInput(e.target.value))
                }
                placeholder="GHA-XXXXXXXXX-X"
                required
              />
            </label>
            <label className="checkbox-row agent-form__span-2">
              <input
                type="checkbox"
                checked={form.guardianUseChildAddress}
                onChange={(e) => updateField("guardianUseChildAddress", e.target.checked)}
              />
              <span>Controller lives at the same address as the child</span>
            </label>
            {!form.guardianUseChildAddress ? (
              <>
                <label className="field">
                  <span>Controller location</span>
                  <input
                    value={form.guardianLocation}
                    onChange={(e) => updateField("guardianLocation", e.target.value)}
                    placeholder="e.g. Kumasi, Asokwa"
                  />
                </label>
                <label className="field">
                  <span>Controller house number</span>
                  <input
                    value={form.guardianHouseNumber}
                    onChange={(e) => updateField("guardianHouseNumber", e.target.value)}
                    placeholder="e.g. H/5"
                  />
                </label>
              </>
            ) : null}
          </div>
        </fieldset>
        ) : formSetup.fields.nextOfKin !== "hidden" ? (
        <fieldset className="agent-fieldset agent-form__section">
          <legend>
            Next of kin
            {formSetup.fields.nextOfKin === "required" ? <Req /> : " (optional)"}
          </legend>
          <div className="agent-form__grid">
            <label className="field">
              <span>
                Name
                {formSetup.fields.nextOfKin === "required" ? <Req /> : null}
              </span>
              <input
                value={form.kinName}
                onChange={(e) => updateField("kinName", e.target.value)}
                placeholder="e.g. Ama Mensah"
                required={formSetup.fields.nextOfKin === "required"}
              />
            </label>
            <label className="field">
              <span>
                Phone number
                {formSetup.fields.nextOfKin === "required" ? <Req /> : null}
              </span>
              <input
                type="tel"
                inputMode="tel"
                value={form.kinPhone}
                onChange={(e) => updateField("kinPhone", e.target.value)}
                placeholder="e.g. 055 987 6543"
                required={formSetup.fields.nextOfKin === "required"}
              />
            </label>
            <label className="field agent-field-checkbox agent-form__span-2">
              <input
                type="checkbox"
                checked={form.kinUseCustomerAddress}
                onChange={(e) => updateField("kinUseCustomerAddress", e.target.checked)}
              />
              <span>Next of kin uses same address as customer</span>
            </label>
            {form.kinUseCustomerAddress ? (
              <p className="muted agent-kin-address-preview agent-form__span-2">
                {form.location || form.houseNumber
                  ? `Address: ${[form.location, form.houseNumber].filter(Boolean).join(", ")}`
                  : "Will use the location and house number entered above."}
              </p>
            ) : (
              <>
                <label className="field">
                  <span>
                    Next of kin location
                    {formSetup.fields.nextOfKin === "required" ? <Req /> : null}
                  </span>
                  <input
                    value={form.kinLocation}
                    onChange={(e) => updateField("kinLocation", e.target.value)}
                    placeholder="e.g. Kumasi, Asokwa"
                    required={formSetup.fields.nextOfKin === "required"}
                  />
                </label>
                <label className="field">
                  <span>Next of kin house number (optional)</span>
                  <input
                    value={form.kinHouseNumber}
                    onChange={(e) => updateField("kinHouseNumber", e.target.value)}
                    placeholder="e.g. H/5"
                  />
                </label>
              </>
            )}
          </div>
        </fieldset>
        ) : null}

        {showDailyContribution ? (
        <section className="agent-form__section">
          <h3 className="agent-form__section-title">Contribution plan</h3>
          <div className="agent-form__grid agent-form__grid--center">
            <label className="field agent-form__field--amount">
              <span>
                {form.accountType === "susu"
                  ? "Daily savings amount (GHS)"
                  : isMeba
                    ? `Contribution amount (GHS)${form.mebaCadence === "flexible" ? " (optional)" : ""}`
                    : "Daily contribution (GHS)"}
                {!isMeba && formSetup.fields.dailyContribution === "required" ? <Req /> : isMeba && form.mebaCadence !== "flexible" ? <Req /> : " (optional)"}
              </span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.dailyContributionAmount}
                onChange={(e) => {
                  const next = e.target.value;
                  if (isValidDailyContributionInput(next)) {
                    updateField("dailyContributionAmount", next);
                  }
                }}
                placeholder={formatAccountAmount((activeForm?.defaultDailyContributionGhs ?? 0))}
                required={
                  isMeba
                    ? form.mebaCadence !== "flexible"
                    : formSetup.fields.dailyContribution === "required"
                }
              />
              <FieldHint>
                {isMeba
                  ? "How much the controller plans to save for the child on this cadence. This is a ledger product — it does not use the Susu 31-box passbook."
                  : formSetup.fields.dailyContribution === "required"
                    ? "Amount the customer is expected to pay each collection day."
                    : "Enter 0.00 if the customer does not pay a fixed amount every day."}
              </FieldHint>
            </label>
            {isMeba ? (
              <>
                <label className="field">
                  <span>
                    Contribution cadence
                    <Req />
                  </span>
                  <select
                    value={form.mebaCadence}
                    onChange={(e) =>
                      updateField("mebaCadence", e.target.value as MebaContributionCadence)
                    }
                  >
                    {(Object.keys(MEBA_CONTRIBUTION_CADENCE_LABELS) as MebaContributionCadence[]).map(
                      (cadence) => (
                        <option key={cadence} value={cadence}>
                          {MEBA_CONTRIBUTION_CADENCE_LABELS[cadence]}
                        </option>
                      )
                    )}
                  </select>
                </label>
                <label className="field">
                  <span>Target amount (GHS, optional)</span>
                  <input
                    inputMode="decimal"
                    value={form.mebaTargetAmount}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (isValidDailyContributionInput(next)) {
                        updateField("mebaTargetAmount", next);
                      }
                    }}
                    placeholder="e.g. 5000"
                  />
                </label>
                <label className="field">
                  <span>Maturity date (optional)</span>
                  <input
                    type="date"
                    value={form.mebaMaturityDate}
                    onChange={(e) => updateField("mebaMaturityDate", e.target.value)}
                    min={new Date().toISOString().slice(0, 10)}
                  />
                </label>
              </>
            ) : null}
          </div>
        </section>
        ) : null}

        <p className="muted agent-form__foot">Account number appears after approval.</p>
      </form>
    </Modal>
    <Modal
      open={open && step === "preview"}
      stacked
      title="Review registration"
      titleId="registration-preview-title"
      subtitle="Check these details, then confirm. Nothing is sent until you confirm."
      onClose={() => {
        if (!submitting) {
          setRecentDuplicates([]);
          setStep("form");
        }
      }}
      panelClassName="modal-panel--70 modal-panel--registration"
      footer={
        <>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setRecentDuplicates([]);
              setStep("form");
            }}
            disabled={submitting}
          >
            Back
          </button>
          {recentDuplicates.length > 0 ? (
            <button
              type="button"
              className="button"
              onClick={() => void handleSubmit(true)}
              disabled={submitting}
            >
              {submitting ? "Submitting…" : "Yes — submit anyway as second account"}
            </button>
          ) : (
            <button
              type="button"
              className="button"
              onClick={() => void handleSubmit(false)}
              disabled={submitting}
            >
              {submitting
                ? isEditMode
                  ? "Resubmitting…"
                  : "Submitting…"
                : isEditMode
                  ? "Resubmit for approval"
                  : "Confirm and submit"}
            </button>
          )}
        </>
      }
    >
      {recentDuplicates.length > 0 ? (
        <div
          className="callover-danger-form"
          role="alert"
          style={{ marginBottom: "1rem" }}
        >
          <p className="callover-danger-form__note" style={{ margin: "0 0 0.5rem" }}>
            <strong>Possible duplicate registration detected (within the last 60 minutes)</strong>
          </p>
          <p style={{ margin: "0 0 0.5rem", fontSize: "0.86rem" }}>
            A customer with the same phone number or Ghana Card was just registered. Check before
            creating a second account (if the wrong account type was submitted, ask the coordinator
            to reject or reverse the earlier one instead):
          </p>
          <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.84rem" }}>
            {recentDuplicates.map((m) => (
              <li key={m.id}>
                <strong>{m.fullName}</strong> · {m.accountType ?? "account"}
                {m.accountNumber ? ` (${m.accountNumber})` : ""} · {m.phone} · status:{" "}
                <strong>{m.status}</strong> (matched{" "}
                {m.matchedBy === "both"
                  ? "phone & Ghana Card"
                  : m.matchedBy === "id_card"
                    ? "Ghana Card"
                    : "phone"}
                )
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <RegistrationPreview
        form={form}
        isOffice={isOffice}
        branchLabel={previewBranch ? `${previewBranch.name} (${previewBranch.code})` : ""}
        agentLabel={previewAgent?.fullName?.trim() || previewAgent?.email || ""}
        photoUrl={photoUrl}
        idCardPhotoUrl={idCardPhotoUrl}
        openingFee={openingFee}
        accountLabel={activeForm?.label ?? form.accountType}
        fields={formSetup.fields}
      />
    </Modal>
    </>
  );
}
