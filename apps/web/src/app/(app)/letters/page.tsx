import { LoadError } from "@/components/workspace/states";
import { canManageLetters } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { IssueLetterForm } from "./issue-letter-form";
import { NewTemplateForm } from "./new-template-form";
import { DeleteLetterButton } from "./delete-letter-button";
import { DeleteTemplateButton } from "./delete-template-button";
import { EmptyState } from "@/components/ui/empty-state";
import { canDownloadLetter } from "./download-rule";
import { DocumentLinkButton } from "../employees/[id]/document-link-button";
import { CompanyChooser, CompanyNotice } from "@/components/workspace/company-chooser";
import { resolveWorkCompany } from "@/lib/company/work-company-server";
import { redirect } from "next/navigation";

export const metadata = { title: "Letters" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "outline",
  pending_approval: "secondary",
  issued: "default",
  void: "destructive",
};

export default async function LettersPage({ searchParams }: { searchParams?: Promise<{ company?: string }> } = {}) {
  const session = await getCurrentSession();
  if (!session) return null;
  // A failed role / employee read is not "No letters yet" and not "no access".
  if (session.loadFailed) return <LoadError what="your account" retryHref="/letters" />;

  const supabase = await createClient();
  // HR works in every company it holds the HR Admin role for, one at a time, whether or not the person has an employee record there.
  // The companies come from the person's roles; an employee with no such role sees only the letters issued for them.
  const { data: companies, error: companiesError } = await supabase.from("companies").select("id, legal_name");
  if (companiesError) return <LoadError what="the letters" retryHref="/letters" note="The companies could not be read, so access could not be checked. This is a problem loading the information, not a missing permission." />;
  const manageable = (companies ?? []).filter((c) => canManageLetters(session.grants, c.id));
  const requested = (await searchParams)?.company;
  const { company, refused, remember } = await resolveWorkCompany(supabase, session, manageable, requested);
  const canManage = manageable.length > 0;
  // The company is written into the address, so this page (and a form left open on it) stays on it whatever is chosen in another tab.
  if (company && !requested && manageable.length > 1) redirect(`/letters?company=${company.id}`);
  if (canManage && !company) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Letters</h1>
        <CompanyChooser companies={manageable} selectedId={null} basePath="/letters" remember={remember} />
        <CompanyNotice refused={refused} shown={null} what="its letters" />
      </div>
    );
  }

  if (!canManage && !session.employeeId) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">Letters</h1>
        <p role="status" className="os-card max-w-2xl p-4 text-sm">You do not have access to letters. Issuing letters is for the HR Admin of a company, and no employee record is linked to your account, so there are no letters of your own to show.</p>
      </div>
    );
  }

  const { data: templates, error: templatesError } = company
    ? await supabase
        .from("letter_templates")
        .select("id, name, template_type, requires_approval")
        .eq("company_id", company.id)
        .is("deleted_at", null)
        .order("name")
    : { data: [] as never[], error: null };

  // The chosen company's people: the issue form offers only them, and the letter list holds only their letters (never two companies in one list).
  const { data: companyEmployees, error: companyEmployeesError } = company
    ? await supabase.from("employees").select("id, first_name, last_name, deleted_at").eq("company_id", company.id).order("first_name")
    : { data: [] as never[], error: null };
  if (companyEmployeesError) return <LoadError what="the letters" retryHref="/letters" />;
  const companyEmployeeIds = (companyEmployees ?? []).map((e) => e.id);

  const lettersQuery = canManage
    ? companyEmployeeIds.length > 0
      ? supabase
          .from("generated_letters")
          .select("id, employee_id, template_id, status, generated_at, file_path")
          .in("employee_id", companyEmployeeIds)
          .order("generated_at", { ascending: false })
      : null
    : session.employeeId
      ? supabase
          .from("generated_letters")
          .select("id, employee_id, template_id, status, generated_at, file_path")
          .eq("employee_id", session.employeeId)
          .order("generated_at", { ascending: false })
      : null;
  const { data: letters, error: lettersError } = lettersQuery ? await lettersQuery : { data: [] as never[], error: null };
  if (templatesError || lettersError) return <LoadError what="the letters" retryHref="/letters" />;

  // No file link is made when the page renders. Each Download asks for a one-minute link for that one letter when it is pressed
  // (openDocumentLink), which applies the same rule again: HR in every status, the employee only once the letter is issued.
  const canDownload = (l: { status: string; file_path: string | null }) => Boolean(l.file_path) && canDownloadLetter(l.status, canManage);

  const employeeIds = [...new Set((letters ?? []).map((l) => l.employee_id))];
  const { data: employees } =
    employeeIds.length > 0 ? await supabase.from("employees").select("id, first_name, last_name").in("id", employeeIds) : { data: [] as never[] };
  const employeeName = new Map((employees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`]));

  const allTemplateIds = [...new Set((letters ?? []).map((l) => l.template_id))];
  const { data: allTemplates } =
    allTemplateIds.length > 0 ? await supabase.from("letter_templates").select("id, name").in("id", allTemplateIds) : { data: [] as never[] };
  const templateNameById = new Map((allTemplates ?? []).map((t) => [t.id, t.name]));

  const employeesForIssue = (companyEmployees ?? []).filter((e) => !e.deleted_at).map((e) => ({ id: e.id, first_name: e.first_name, last_name: e.last_name }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{company ? `Letters: ${company.legal_name}` : "Letters"}</h1>
        <p className="text-muted-foreground">
          {canManage
            ? "Issue employment letters from templates; some require CEO/CTO sign-off before they're issued."
            : "Letters HR has issued for you."}
        </p>
      </div>

      {company ? <CompanyChooser companies={manageable} selectedId={company.id} basePath="/letters" remember={remember} /> : null}
      {company && refused ? <CompanyNotice refused shown={company.legal_name} what="its letters" /> : null}
      {!canManage && requested ? <p role="status" className="text-sm" data-testid="company-notice">The company in this link is not one you can manage letters for. These are your own letters.</p> : null}

      {canManage ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Issue a letter for {company!.legal_name}</CardTitle>
            </CardHeader>
            <CardContent>
              {templates && templates.length > 0 ? (
                <IssueLetterForm key={company!.id} employees={employeesForIssue} templates={templates} />
              ) : (
                <p className="text-sm text-muted-foreground">Create a template first.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>New template for {company!.legal_name}</CardTitle>
            </CardHeader>
            <CardContent>
              <NewTemplateForm key={company!.id} companyId={company!.id} />
            </CardContent>
          </Card>
        </div>
      ) : null}

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle>Templates</CardTitle>
          </CardHeader>
          <CardContent>
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Requires approval</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(templates ?? []).map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="min-w-0 break-words">{t.name}</TableCell>
                    <TableCell className="capitalize">{t.template_type.replace(/_/g, " ")}</TableCell>
                    <TableCell>{t.requires_approval ? "Yes" : "No"}</TableCell>
                    <TableCell>
                      <DeleteTemplateButton templateId={t.id} />
                    </TableCell>
                  </TableRow>
                ))}
                {(templates ?? []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4}>
                      <EmptyState dense title="No templates yet." />
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{canManage ? "Issued letters" : "My letters"}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table stack>
            <TableHeader>
              <TableRow>
                {canManage ? <TableHead>Employee</TableHead> : null}
                <TableHead>Template</TableHead>
                <TableHead>Generated</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(letters ?? []).map((l) => (
                <TableRow key={l.id}>
                  {canManage ? <TableCell className="min-w-0 break-words">{employeeName.get(l.employee_id) ?? "—"}</TableCell> : null}
                  <TableCell>{templateNameById.get(l.template_id) ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{new Date(l.generated_at).toLocaleDateString()}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[l.status] ?? "outline"}>{l.status.replace(/_/g, " ")}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      {canDownload(l) ? (
                        <DocumentLinkButton store="letter" documentId={l.id} label="Download" />
                      ) : !canManage && l.file_path && l.status === "pending_approval" ? (
                        <span className="text-sm text-muted-foreground">Available once it is approved</span>
                      ) : null}
                      {canManage ? <DeleteLetterButton letterId={l.id} /> : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {(letters ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={canManage ? 5 : 4}>
                    <EmptyState dense title="No letters yet." />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
