import { redirect } from "next/navigation";
import { APP_HOME } from "@/app/lib/appHome";

export default function RootPage() {
    redirect(APP_HOME);
}
