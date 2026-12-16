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

export const metadata = { title: "Letters" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "outline",
  pending_approval: "secondary",
  issued: "default",
  void: "destructive",
};

export default async function LettersPage() {
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  const { data: employee, error: employeeError } = session.employeeId
    ? await supabase.from("employees").select("company_id").eq("id", session.employeeId).single()
    : { data: null, error: null };
  // A failed read is not "No letters yet".
  if (employeeError) return <LoadError what="the letters" retryHref="/letters" />;

  const canManage = employee ? canManageLetters(session.grants, employee.company_id) : false;

  const { data: templates, error: templatesError } = employee
    ? await supabase
        .from("letter_templates")
        .select("id, name, template_type, requires_approval")
        .eq("company_id", employee.company_id)
        .is("deleted_at", null)
        .order("name")
    : { data: [] as never[], error: null };

  const lettersQuery = canManage
    ? supabase
        .from("generated_letters")
        .select("id, employee_id, template_id, status, generated_at, file_path")
        .order("generated_at", { ascending: false })
    : session.employeeId
      ? supabase
          .from("generated_letters")
          .select("id, employee_id, template_id, status, generated_at, file_path")
          .eq("employee_id", session.employeeId)
          .order("generated_at", { ascending: false })
      : null;
  const { data: letters, error: lettersError } = lettersQuery ? await lettersQuery : { data: [] as never[], error: null };
  if (templatesError || lettersError) return <LoadError what="the letters" retryHref="/letters" />;

  const downloadUrlByLetter = new Map(
    await Promise.all(
      (letters ?? []).map(async (l) => {
        // An employee gets the file only once the letter is issued (the storage policy enforces the same rule); HR keeps downloading for review.
        if (!l.file_path || !canDownloadLetter(l.status, canManage)) return [l.id, null] as const;
        const { data } = await supabase.storage.from("letters").createSignedUrl(l.file_path, 300);
        return [l.id, data?.signedUrl ?? null] as const;
      }),
    ),
  );

  const employeeIds = [...new Set((letters ?? []).map((l) => l.employee_id))];
  const { data: employees } =
    employeeIds.length > 0 ? await supabase.from("employees").select("id, first_name, last_name").in("id", employeeIds) : { data: [] as never[] };
  const employeeName = new Map((employees ?? []).map((e) => [e.id, `${e.first_name} ${e.last_name}`]));

  const allTemplateIds = [...new Set((letters ?? []).map((l) => l.template_id))];
  const { data: allTemplates } =
    allTemplateIds.length > 0 ? await supabase.from("letter_templates").select("id, name").in("id", allTemplateIds) : { data: [] as never[] };
  const templateNameById = new Map((allTemplates ?? []).map((t) => [t.id, t.name]));

  const employeesForIssue = canManage
    ? (await supabase.from("employees").select("id, first_name, last_name").is("deleted_at", null).eq("company_id", employee!.company_id).order("first_name")).data ?? []
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Letters</h1>
        <p className="text-muted-foreground">
          {canManage
            ? "Issue employment letters from templates; some require CEO/CTO sign-off before they're issued."
            : "Letters HR has issued for you."}
        </p>
      </div>

      {canManage ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Issue a letter</CardTitle>
            </CardHeader>
            <CardContent>
              {templates && templates.length > 0 ? (
                <IssueLetterForm employees={employeesForIssue} templates={templates} />
              ) : (
                <p className="text-sm text-muted-foreground">Create a template first.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>New template</CardTitle>
            </CardHeader>
            <CardContent>
              <NewTemplateForm companyId={employee!.company_id} />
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
                      {downloadUrlByLetter.get(l.id) ? (
                        <a href={downloadUrlByLetter.get(l.id)!} className="text-sm text-accent hover:underline">
                          Download
                        </a>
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
