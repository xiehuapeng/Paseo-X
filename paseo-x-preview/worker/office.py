"""Run only with LibreOffice's own Python, against a one-use, local UNO pipe."""
import sys
import time

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.connection import NoConnectException
from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
from com.sun.star.document.UpdateDocMode import NO_UPDATE


def properties(**values):
    props = []
    for key, value in values.items():
        prop = PropertyValue()
        prop.Name = key
        prop.Value = value
        props.append(prop)
    return tuple(props)


def export(pipe, source, target, pdf_filter):
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    until = time.monotonic() + 45
    while True:
        try:
            ctx = resolver.resolve("uno:" + pipe)
            break
        except NoConnectException:
            if time.monotonic() >= until:
                raise SystemExit(75)
            time.sleep(0.15)
    desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
    try:
        doc = desktop.loadComponentFromURL(source, "_blank", 0, properties(
            Hidden=True, Silent=True, ReadOnly=True, PickListEntry=False,
            MacroExecutionMode=NEVER_EXECUTE, UpdateDocMode=NO_UPDATE
        ))
        if doc is None:
            raise ValueError("Document did not open")
        try:
            doc.storeToURL(target, properties(FilterName=pdf_filter))
        finally:
            doc.close(True)
    finally:
        desktop.terminate()


if __name__ == "__main__":
    export(*sys.argv[1:])
